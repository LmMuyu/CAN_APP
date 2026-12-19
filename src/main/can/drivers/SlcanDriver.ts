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

    await new Promise<void>((resolve, reject) => {
      port.open((err) => (err ? reject(err) : resolve()))
    })

    // 标准流程：关闭通道 -> 设置 CAN 波特率 -> 打开通道（slcan 指令以 CR 结尾）
    await this.writeCommand('C')
    await this.writeCommand(SLCAN_BAUD_CMD[options.canBaud ?? 500000] ?? 'S6')
    await this.writeCommand('O')
  }

  async close(): Promise<void> {
    if (!this.port) return
    try {
      await this.writeCommand('C')
    } catch {
      // 关闭流程中忽略指令下发失败
    }
    const port = this.port
    this.port = null
    await new Promise<void>((resolve) => port.close(() => resolve()))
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

  private writeCommand(command: string): Promise<void> {
    return new Promise((resolve, reject) => {
      if (!this.port) {
        reject(new Error('串口未打开'))
        return
      }
      this.port.write(command + '\r', (err) => (err ? reject(err) : resolve()))
    })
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
