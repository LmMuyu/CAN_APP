import { createWriteStream, type WriteStream } from 'node:fs'
import type { CanFrame } from '../../shared/can'
import { bytesToHex } from '../../shared/hex'

function csvCell(value: string | number): string {
  const s = String(value)
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

/**
 * CSV 流式记录器（主进程）。
 * - 写盘独立于 UI：界面暂停刷新或设置过滤都不会中断原始记录；
 * - 串行写队列等待 drain，缓解高帧率下的背压问题；
 * - UTF-8 BOM 保证 Excel 直接打开中文/表头不乱码。
 */
export class CsvRecorder {
  private stream: WriteStream | null = null
  private writeChain: Promise<void> = Promise.resolve()
  count = 0

  get recording(): boolean {
    return this.stream !== null
  }

  start(filePath: string): void {
    if (this.stream) this.stream.destroy()
    this.stream = createWriteStream(filePath, { encoding: 'utf8' })
    this.stream.write('\uFEFF')
    this.stream.write(
      [
        'timestamp_iso',
        'timestamp_ms',
        'direction',
        'id_hex',
        'frame_type',
        'fd',
        'brs',
        'dlc',
        'data_hex'
      ]
        .map(csvCell)
        .join(',') + '\r\n'
    )
    this.count = 0
  }

  write(frame: CanFrame): void {
    const stream = this.stream
    if (!stream) return

    const row = [
      new Date(frame.ts).toISOString(),
      frame.ts,
      frame.direction,
      '0x' + frame.id.toString(16).toUpperCase().padStart(frame.extended ? 8 : 3, '0'),
      frame.extended ? 'ext' : 'std',
      frame.fd ? 1 : 0,
      frame.brs ? 1 : 0,
      frame.dlc,
      bytesToHex(frame.data)
    ]
      .map(csvCell)
      .join(',')

    // 串行化写入并等待回调，形成最简单的背压传导
    this.writeChain = this.writeChain.then(
      () =>
        new Promise<void>((resolve) => {
          stream.write(row + '\r\n', () => resolve())
        })
    )
    this.count += 1
  }

  async stop(): Promise<void> {
    if (!this.stream) return
    const stream = this.stream
    this.stream = null
    await this.writeChain.catch(() => undefined)
    await new Promise<void>((resolve) => stream.end(() => resolve()))
    this.writeChain = Promise.resolve()
  }
}
