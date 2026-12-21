import { SerialPort } from 'serialport'
import type { CanFrame, CanFrameInput, ConnectOptions } from '../../../shared/can'
import type { CanDriver } from './types'

/** slcan（LAWICEL）标准波特率指令表：S0~S8 */
const SLCAN_BAUD_CMD: Record<number, string> = {
  10000: 'S0',
  20000: 'S1',
  50000: 'S2',
  100000: 'S3',
  125000: 'S4',
  250000: 'S5',
  500000: 'S6',
  800000: 'S7',
  1000000: 'S8'
}

/** 打开串口（含 native CreateFile）超时：个别 USB 串口驱动在异常后可能永不回调 */
const OPEN_TIMEOUT_MS = 6000
/** 单条 slcan 指令写入超时 */
const WRITE_TIMEOUT_MS = 2500
/** 关闭前下发 C 指令的超时（可更短） */
const CLOSE_CMD_TIMEOUT_MS = 1500
/** port.close 原生关闭超时 */
const CLOSE_TIMEOUT_MS = 3000

/** 给不保证回调的串口 Promise 加超时兜底，避免 IPC Promise 永久悬挂、按钮一直转圈 */
function withTimeout<T>(task: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`${label}超时（${ms}ms），串口可能被占用、设备已拔出或驱动无响应`))
    }, ms)
  })
  return Promise.race([task, timeout]).finally(() => {
    if (timer) clearTimeout(timer)
  })
}

/**
 * slcan（LAWICEL 协议）串口 CAN 适配器。
 * 适用：刷了 slcan/candleLight 固件的 CANable、部分 USB2CAN 串口设备。
 *
 * 注意：经典 slcan 只支持 CAN 2.0（8 字节），不支持 CAN FD。
 * 市面上标称“CANFD 转串口”的模块大多使用厂商私有帧格式，
 * 需拿到串口协议文档（帧头/长度/命令字/校验）后另写一个 VendorSerialDriver。
 */
export class SlcanDriver implements CanDriver {
  readonly id = 'slcan'
  private port: SerialPort | null = null
  private handler: ((frame: CanFrame) => void) | null = null
  private rxBuffer = ''

  onFrame(handler: (frame: CanFrame) => void): void {
    this.handler = handler
  }

  async open(options: ConnectOptions): Promise<void> {
    if (options.fd) {
      throw new Error('标准 slcan 协议不支持 CAN FD；CANFD 串口模块需要厂商私有协议适配器')
    }
    if (!options.path) throw new Error('请选择串口（COM 口）')

    const port = new SerialPort({
      path: options.path,
      baudRate: options.serialBaud ?? 115200,
      autoOpen: false
    })
    this.port = port
    port.on('data', (chunk: Buffer) => this.handleData(chunk.toString('ascii')))
    // 必须注册 error 监听：运行期串口异常（掉线/IO 错误）若无人监听会作为 uncaughtException 拖垮主进程
    port.on('error', (err) => {
      console.error('[SlcanDriver] 串口异步错误：', err)
    })

    try {
      await this.openPort(port, options.path)

      // 标准流程：关闭通道 -> 设置 CAN 波特率 -> 打开通道（slcan 指令以 CR 结尾）
      await this.writeCommand('C')
      await this.writeCommand(SLCAN_BAUD_CMD[options.canBaud ?? 500000] ?? 'S6')
      await this.writeCommand('O')
    } catch (err) {
      // 打开或握手失败时必须释放半开/已开句柄，否则 COM 口会被孤儿 SerialPort 长期占用，
      // 之后本应用或其他程序再打开该口只会得到 Access denied
      await this.forceRelease(port)
      if (this.port === port) this.port = null
      throw err
    }
  }

  async close(): Promise<void> {
    const port = this.port
    if (!port) return
    // 先摘除引用，保证 close 重入时不会重复关闭
    this.port = null

    // 关闭前尽力下发 slcan 关通道指令；失败/超时都不能阻止后续原生关闭
    try {
      await this.writeCommandOn(port, 'C\r', CLOSE_CMD_TIMEOUT_MS)
    } catch {
      // 关闭流程中忽略指令下发失败
    }
    await this.forceRelease(port)
  }

  async send(frame: CanFrameInput): Promise<void> {
    if (frame.fd) throw new Error('当前 slcan 适配器不支持 CAN FD 帧')
    if (frame.data.length > 8) throw new Error('经典 CAN 单帧数据不能超过 8 字节')

    const idText = frame.extended
      ? frame.id.toString(16).toUpperCase().padStart(8, '0')
      : frame.id.toString(16).toUpperCase().padStart(3, '0')
    const dlc = frame.dlc ?? frame.data.length
    const dataText = frame.data.map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join('')
    // t = 标准数据帧，T = 扩展数据帧
    await this.writeCommand(`${frame.extended ? 'T' : 't'}${idText}${dlc.toString(16)}${dataText}`)
  }

  /** 打开串口；对“原生 open 回调永不返回”和“超时后回调才迟到”都做兜底 */
  private openPort(port: SerialPort, path: string): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let settled = false

      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        // 原生层 open 可能仍在排队；注册一次性 open，若迟到成功则立刻关闭，避免句柄泄漏
        port.once('open', () => {
          try {
            port.close(() => undefined)
          } catch {
            // 忽略迟到端口的关闭异常
          }
        })
        reject(
          new Error(
            `打开串口 ${path} 超时（${OPEN_TIMEOUT_MS}ms）：端口可能被其他程序独占、设备驱动异常或设备已拔出`
          )
        )
      }, OPEN_TIMEOUT_MS)

      port.open((err) => {
        if (settled) {
          // 已按超时失败：若 open 实际迟到成功，立即关闭释放 COM 口
          if (!err) {
            try {
              port.close(() => undefined)
            } catch {
              // 忽略迟到端口的关闭异常
            }
          }
          return
        }
        settled = true
        clearTimeout(timer)
        if (err) reject(err)
        else resolve()
      })
    })
  }

  private writeCommand(command: string, timeoutMs = WRITE_TIMEOUT_MS): Promise<void> {
    if (!this.port) return Promise.reject(new Error('串口未打开'))
    return this.writeCommandOn(this.port, `${command}\r`, timeoutMs)
  }

  private writeCommandOn(port: SerialPort, chunk: string, timeoutMs: number): Promise<void> {
    return withTimeout(
      new Promise<void>((resolve, reject) => {
        port.write(chunk, (err) => (err ? reject(err) : resolve()))
      }),
      timeoutMs,
      '串口指令写入'
    )
  }

  /** 尽最大努力关闭并销毁串口；任何异常都不外抛，保证 CanBus 断开流程一定能结束 */
  private async forceRelease(port: SerialPort): Promise<void> {
    try {
      await withTimeout(
        new Promise<void>((resolve) => {
          try {
            port.close(() => resolve())
          } catch {
            resolve()
          }
        }),
        CLOSE_TIMEOUT_MS,
        '关闭串口'
      )
    } catch (err) {
      console.error('[SlcanDriver] 关闭串口超时，强制销毁流：', err)
    }
    try {
      port.destroy()
    } catch {
      // 销毁失败无需再处理
    }
  }

  private handleData(text: string): void {
    this.rxBuffer += text
    let sep: number
    // slcan 应答与帧以 CR/LF 结束，逐行切出
    while ((sep = this.rxBuffer.search(/[\r\n]/)) >= 0) {
      const line = this.rxBuffer.slice(0, sep).trim()
      this.rxBuffer = this.rxBuffer.slice(sep + 1)
      if (line) this.parseLine(line)
    }
  }

  private parseLine(line: string): void {
    const type = line[0]
    if (type !== 't' && type !== 'T' && type !== 'r' && type !== 'R') return

    const extended = type === 'T' || type === 'R'
    const isRemote = type === 'r' || type === 'R'
    const idLength = extended ? 8 : 3
    if (line.length < 1 + idLength + 1) return

    let cursor = 1
    const id = parseInt(line.slice(cursor, cursor + idLength), 16)
    cursor += idLength
    const dlc = parseInt(line.slice(cursor, cursor + 1), 16)
    cursor += 1
    if (!Number.isFinite(id) || !Number.isFinite(dlc)) return

    const data: number[] = []
    if (!isRemote) {
      for (let i = 0; i < dlc; i += 1) {
        const byteText = line.slice(cursor, cursor + 2)
        cursor += 2
        if (byteText.length < 2) return
        data.push(parseInt(byteText, 16))
      }
    }

    this.handler?.({
      id,
      extended,
      fd: false,
      dlc,
      data,
      ts: Date.now(),
      direction: 'rx'
    })
  }
}
