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

  async connect(options: ConnectOptions): Promise<void> {
    // 切换驱动前先释放旧设备
    await this.disconnect()

    const driver = createDriver(options.driverId)
    driver.onFrame((frame) => this.handleIncoming(frame))
    await driver.open(options)

    this.driver = driver
    this.activeDriverId = options.driverId
    this.flushTimer = setInterval(() => this.flush(), 32)
  }

  async disconnect(): Promise<void> {
    if (this.flushTimer) {
      clearInterval(this.flushTimer)
      this.flushTimer = null
    }
    this.flush()

    if (this.driver) {
      const driver = this.driver
      this.driver = null
      this.activeDriverId = null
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
