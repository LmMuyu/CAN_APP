/**
 * 十六进制 / 字节数组 / CAN ID 转换的纯函数工具。
 * 不依赖 Node 或 Electron，主进程与渲染进程均可使用。
 */

export function bytesToHex(data: ArrayLike<number>, separator = ' '): string {
  return Array.from(data, (b) => b.toString(16).toUpperCase().padStart(2, '0')).join(separator)
}

/**
 * 解析用户输入的 Hex 字符串，容忍空格、逗号、分号、0x 前缀与换行。
 * 非法输入时抛出带中文说明的错误。
 */
export function hexToBytes(input: string): number[] {
  const cleaned = input.replace(/0[xX]/g, '').replace(/[\s,;，；]+/g, '')
  if (cleaned.length === 0) return []
  if (!/^[0-9a-fA-F]*$/.test(cleaned)) {
    const bad = cleaned.match(/[^0-9a-fA-F]/)
    throw new Error(`包含非法十六进制字符：${bad ? bad[0] : ''}`)
  }
  if (cleaned.length % 2 !== 0) {
    throw new Error('十六进制字符数必须为偶数（每个字节两位）')
  }
  const out: number[] = []
  for (let i = 0; i < cleaned.length; i += 2) {
    out.push(parseInt(cleaned.slice(i, i + 2), 16))
  }
  return out
}

export function formatCanId(id: number, extended: boolean): string {
  return '0x' + id.toString(16).toUpperCase().padStart(extended ? 8 : 3, '0')
}

/** 解析 CAN ID 输入（十六进制，可带 0x），并校验标准/扩展帧范围 */
export function parseCanId(input: string, extended: boolean): number {
  const cleaned = input.trim().replace(/^0[xX]/, '')
  if (!/^[0-9a-fA-F]+$/.test(cleaned)) {
    throw new Error('CAN ID 必须是十六进制数（可带 0x 前缀）')
  }
  const value = parseInt(cleaned, 16)
  const max = extended ? 0x1fffffff : 0x7ff
  if (!Number.isFinite(value) || value < 0 || value > max) {
    throw new Error(extended ? '扩展帧 ID 范围为 0x0 ~ 0x1FFFFFFF' : '标准帧 ID 范围为 0x0 ~ 0x7FF')
  }
  return value
}

/** 文本模式发送：按 UTF-8 编码为字节 */
export function asciiToBytes(text: string): number[] {
  return Array.from(new TextEncoder().encode(text))
}
