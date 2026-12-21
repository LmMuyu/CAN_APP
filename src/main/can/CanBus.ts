import { BrowserWindow } from 'electron'
import { SerialPort } from 'serialport'
import type {
  CanFrame,
  CanFrameInput,
  ConnectOptions,
  DriverDescriptor,
  SerialPortInfo
} from '../../shared/can'
import { CsvRecorder } from '../recorder/CsvRecorder'
import { createDriver, DRIVER_DESCRIPTORS } from './drivers'
import type { CanDriver } from './drivers/types'

/**
 * CAN 总线总管（主进程）：
 * 驱动生命周期、接收帧批量聚合（32ms 一包）、TX/RX 全量 CSV 记录、
 * 以及向所有渲染窗口广播帧批次。
 */
export class CanBus {
  readonly recorder = new CsvRecorder()
  private driver: CanDriver | null = null
  private activeDriverId: string | null = null
  private pendingFrames: CanFrame[] = []
  private flushTimer: ReturnType<typeof setInterval> | null = null
  /** 连接/断开生命周期串行链，防止 HMR 重挂载或重入点击造成驱动交错、句柄泄漏 */
  private lifecycleChain: Promise<unknown> = Promise.resolve()

  /** 所有连接/断开操作排队执行；链条本身不会因上一次失败而断裂 */
  private exclusive<T>(task: () => Promise<T>): Promise<T> {
    const run = this.lifecycleChain.then(task, task)
    this.lifecycleChain = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  listDrivers(): DriverDescriptor[] {
    return DRIVER_DESCRIPTORS
  }

  async listPorts(): Promise<SerialPortInfo[]> {
    const ports = await SerialPort.list()
    return ports.map((p) => ({
      path: p.path,
      manufacturer: p.manufacturer,
      serialNumber: p.serialNumber,
      vendorId: p.vendorId,
      productId: p.productId
    }))
  }

  connect(options: ConnectOptions): Promise<void> {
    return this.exclusive(async () => {
      // 切换驱动前先释放旧设备（内部方法，避免与 exclusive 链嵌套死锁）
      await this.disconnectInternal()

      const driver = createDriver(options.driverId)
      driver.onFrame((frame) => this.handleIncoming(frame))
      try {
        await driver.open(options)
      } catch (err) {
        // open 失败时驱动内部已尽力释放串口；这里再兜底关闭一次，杜绝孤儿句柄占用 COM 口
        await driver.close().catch((closeErr) => {
          console.error('[CanBus] 连接失败后清理驱动异常：', closeErr)
        })
        throw err
      }

      this.driver = driver
      this.activeDriverId = options.driverId
      if (this.flushTimer) clearInterval(this.flushTimer)
      this.flushTimer = setInterval(() => this.flush(), 32)
    })
  }

  disconnect(): Promise<void> {
    return this.exclusive(() => this.disconnectInternal())
  }

  private async disconnectInternal(): Promise<void> {
    if (this.flushTimer) {
      clearInterval(this.flushTimer)
      this.flushTimer = null
    }
    this.flush()

    if (this.driver) {
      const driver = this.driver
      this.driver = null
      this.activeDriverId = null
      // 驱动 close 已保证内部所有等待都有超时兜底，这里再加一层 catch 防止意外抛出
      await driver.close().catch((err) => {
        console.error('[CanBus] 关闭驱动失败：', err)
      })
    }
  }

  async send(input: CanFrameInput): Promise<void> {
    if (!this.driver) throw new Error('设备未连接')

    const frame: CanFrame = {
      id: input.id,
      extended: input.extended,
      fd: input.fd,
      brs: input.brs,
      dlc: input.data.length,
      data: input.data,
      ts: Date.now(),
      direction: 'tx'
    }

    // 发送帧同样入 CSV 与监控表（TX 方向），随后才真正交给硬件
    this.recorder.write(frame)
    this.pendingFrames.push(frame)
    await this.driver.send(input)
  }

  getActiveDriverId(): string | null {
    return this.activeDriverId
  }

  private handleIncoming(frame: CanFrame): void {
    this.recorder.write(frame)
    this.pendingFrames.push(frame)
  }

  private flush(): void {
    if (this.pendingFrames.length === 0) return
    const batch = this.pendingFrames
    this.pendingFrames = []
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send('can:frames', batch)
    }
  }
}
