import type { CanFrame, CanFrameInput, ConnectOptions } from '../../../shared/can'
import type { CanDriver } from './types'

/**
 * 虚拟 CAN 设备：无硬件时跑通“接收 -> 批量 IPC -> 虚拟表格 -> CSV 记录”全链路，
 * 并对每次发送产生一帧模拟应答，方便验证发送/显示方向。
 */
export class VirtualDriver implements CanDriver {
  readonly id = 'virtual'
  private handler: ((frame: CanFrame) => void) | null = null
  private timer: ReturnType<typeof setInterval> | null = null
  private seq = 0

  onFrame(handler: (frame: CanFrame) => void): void {
    this.handler = handler
  }

  async open(_options: ConnectOptions): Promise<void> {
    this.seq = 0
    this.timer = setInterval(() => this.tick(), 20) // 50 帧/秒
  }

  private tick(): void {
    this.seq += 1
    const candidates = [0x123, 0x18ff50e5, 0x0cf00400, 0x2a1]
    const id = candidates[this.seq % candidates.length]
    const data = [
      this.seq & 0xff,
      (this.seq >> 8) & 0xff,
      0x01,
      0x02,
      0xaa,
      0xbb,
      0xcc,
      this.seq % 100
    ]
    this.handler?.({
      id,
      extended: id > 0x7ff,
      fd: false,
      dlc: data.length,
      data,
      ts: Date.now(),
      direction: 'rx'
    })
  }

  async send(frame: CanFrameInput): Promise<void> {
    // 模拟从节点应答：ID + 0x10，原样回显数据
    const limit = frame.extended ? 0x1fffffff : 0x7ff
    const reply: CanFrame = {
      id: Math.min(frame.id + 0x10, limit),
      extended: frame.extended,
      fd: frame.fd,
      brs: frame.brs,
      dlc: frame.data.length,
      data: frame.data.slice(),
      ts: Date.now(),
      direction: 'rx'
    }
    setTimeout(() => this.handler?.(reply), 5)
  }

  async close(): Promise<void> {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }
}
