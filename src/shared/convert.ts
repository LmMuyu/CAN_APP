/**
 * 报文字节 → 整数 / 浮点数 / 常用文本编码 的纯函数转换器（数据转换面板内核）。
 * 不依赖 Vue / Electron，渲染进程与未来的 DBC 模块均可复用。
 *
 * 区间规则：连续字节 [start, start + length)。
 * - Intel（小端）：低下标字节为最低有效字节；
 * - Motorola（大端）：低下标字节为最高有效字节。
 */
import type { CanFrame } from './can'
import { bytesToHex } from './hex'

export type ByteOrder = 'intel' | 'motorola'
export type IntSign = 'unsigned' | 'signed'
export type FloatPrecision = 'auto' | 'f32' | 'f64'

/** 卡片内选择的转换目标类型：浮点 / 整数 */
export type ConversionKind = 'float' | 'int'

/**
 * 一条跟踪规则：跟踪某个 CAN ID 的帧，并把它的一段连续字节按所选类型转换。
 * 连续字节区间为 [rangeStart, rangeStart + rangeLength)。
 * 区间由卡片字节条上的两步点选产生：第一次点击起始字节、第二次点击结束字节。
 */
export interface ConversionRule {
  /** 目标 CAN ID 的 HEX 文本（可带 0x）；空串表示尚未选择 ID，不参与表格转换 */
  idText: string
  /** 区间起始字节下标（从 0 开始） */
  rangeStart: number
  /** 区间字节长度 */
  rangeLength: number
  byteOrder: ByteOrder
}

/**
 * 一张「跟踪数据帧」卡片对应的统一规则：
 * 同一张卡片内可随时在浮点 / 整数之间切换，类型专属参数（精度 / 符号）始终保留。
 */
export interface TrackedConversionRule extends ConversionRule {
  /** 卡片内当前选择的转换类型 */
  kind: ConversionKind
  /** 浮点模式：精度可选自动 / 固定 Float32 / Float64 */
  precision: FloatPrecision
  /** 整数模式：无符号 / 有符号二补码 */
  sign: IntSign
}

/**
 * 数据转换面板的全部状态（仅保存在渲染进程内存中，不持久化）。
 * 所有被跟踪的数据帧卡片放在同一个列表中，浮点 / 整数类型在各卡片内单独选择。
 */
export interface ConverterState {
  rules: TrackedConversionRule[]
}

export function createTrackedRule(
  idText = '',
  kind: ConversionKind = 'float'
): TrackedConversionRule {
  return {
    idText,
    kind,
    rangeStart: 0,
    rangeLength: 4,
    byteOrder: 'intel',
    precision: 'auto',
    sign: 'unsigned'
  }
}

export function createDefaultConverterState(): ConverterState {
  return { rules: [] }
}

export function rangeIndices(start: number, length: number): number[] {
  return Array.from({ length }, (_, i) => start + i)
}

/** 取出指定下标字节（去重升序）；任一下标越界则返回 null */
function pickBytes(data: ArrayLike<number>, indices: number[]): number[] | null {
  if (indices.length === 0) return null
  const sorted = [...new Set(indices)].sort((a, b) => a - b)
  const out: number[] = []
  for (const index of sorted) {
    if (!Number.isInteger(index) || index < 0 || index >= data.length) return null
    out.push(data[index])
  }
  return out
}

/**
 * 将任意数量（1~8）的字节组装为整数，使用 BigInt 避免 32 位以上精度丢失。
 * 有符号时按总位数做二补码还原。
 */
export function bytesToInteger(
  data: ArrayLike<number>,
  indices: number[],
  byteOrder: ByteOrder,
  signed: boolean
): bigint | null {
  const bytes = pickBytes(data, indices)
  if (!bytes) return null

  const count = bytes.length
  let value = 0n
  if (byteOrder === 'intel') {
    for (let i = 0; i < count; i++) value += BigInt(bytes[i]) << BigInt(8 * i)
  } else {
    for (let i = 0; i < count; i++) value += BigInt(bytes[i]) << BigInt(8 * (count - 1 - i))
  }

  if (signed) {
    const bits = BigInt(8 * count)
    const signBit = 1n << (bits - 1n)
    if (value >= signBit) value -= 1n << bits
  }
  return value
}

/**
 * 字节解析为浮点数：
 * - f32 必须恰好 4 字节；f64 必须恰好 8 字节；
 * - auto 按数量自动选择（4→Float32，8→Float64），其余数量返回 null。
 */
export function bytesToFloat(
  data: ArrayLike<number>,
  indices: number[],
  byteOrder: ByteOrder,
  precision: FloatPrecision
): number | null {
  const bytes = pickBytes(data, indices)
  if (!bytes) return null

  const count = bytes.length
  let width: 4 | 8
  if (precision === 'f32') width = 4
  else if (precision === 'f64') width = 8
  else if (count === 4) width = 4
  else if (count === 8) width = 8
  else return null

  if (count !== width) return null

  const buffer = new ArrayBuffer(width)
  const view = new Uint8Array(buffer)
  for (let i = 0; i < width; i++) view[i] = bytes[i]

  const dataView = new DataView(buffer)
  return width === 4
    ? dataView.getFloat32(0, byteOrder === 'intel')
    : dataView.getFloat64(0, byteOrder === 'intel')
}

/** 浮点显示格式化：最多 6 位小数并去尾零；过大/过小用科学计数法；NaN/Infinity 原样显示 */
export function formatFloat(value: number): string {
  if (Number.isNaN(value)) return 'NaN'
  if (!Number.isFinite(value)) return value > 0 ? 'Infinity' : '-Infinity'
  const abs = Math.abs(value)
  if (abs !== 0 && (abs >= 1e12 || abs < 1e-6)) return value.toExponential(6)
  return String(Number(value.toFixed(6)))
}

/** 区间字节 → 可打印 ASCII（不可打印字节以 · 占位） */
export function bytesToAscii(data: ArrayLike<number>, start: number, length: number): string {
  let out = ''
  const end = Math.min(start + length, data.length)
  for (let i = start; i < end; i++) {
    const b = data[i]
    out += b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : '·'
  }
  return out
}

/** 区间字节 → 二进制位串（每字节 8 位，空格分隔） */
export function bytesToBinary(data: ArrayLike<number>, start: number, length: number): string {
  const parts: string[] = []
  const end = Math.min(start + length, data.length)
  for (let i = start; i < end; i++) parts.push(data[i].toString(2).padStart(8, '0'))
  return parts.join(' ')
}

/** 区间字节 → BCD 数字串；任一字节高/低半字节大于 9（非法 BCD）时返回 null */
export function bytesToBcd(data: ArrayLike<number>, start: number, length: number): string | null {
  const parts: string[] = []
  const end = Math.min(start + length, data.length)
  for (let i = start; i < end; i++) {
    const b = data[i]
    const high = b >> 4
    const low = b & 0x0f
    if (high > 9 || low > 9) return null
    parts.push(`${high}${low}`)
  }
  return parts.join(' ')
}

export interface RangeInterpretation {
  hex: string
  binary: string
  ascii: string
  bcd: string | null
  /** 整段区间的无符号十进制值（BigInt 字符串） */
  unsigned: string
  /** 整段区间的有符号十进制值（二补码） */
  signed: string
  /** 按位拼接的原始 HEX（不受符号影响），如 0x3F800000 */
  concatHex: string
  /** 仅区间长度为 4 时有值 */
  float32: number | null
  /** 仅区间长度为 8 时有值 */
  float64: number | null
}

/** 一次给出连续字节区间的全部类型解释，供帧检查器面板渲染 */
export function interpretByteRange(
  data: ArrayLike<number>,
  start: number,
  length: number,
  byteOrder: ByteOrder
): RangeInterpretation | null {
  if (length <= 0 || start < 0 || start >= data.length) return null
  const len = Math.min(length, data.length - start)
  const indices = rangeIndices(start, len)

  const unsigned = bytesToInteger(data, indices, byteOrder, false)
  const signed = bytesToInteger(data, indices, byteOrder, true)
  if (unsigned === null || signed === null) return null

  return {
    hex: bytesToHex(Array.from({ length: len }, (_, i) => data[start + i])),
    binary: bytesToBinary(data, start, len),
    ascii: bytesToAscii(data, start, len),
    bcd: bytesToBcd(data, start, len),
    unsigned: unsigned.toString(),
    signed: signed.toString(),
    concatHex: '0x' + unsigned.toString(16).toUpperCase().padStart(len * 2, '0'),
    float32: len === 4 ? bytesToFloat(data, indices, byteOrder, 'f32') : null,
    float64: len === 8 ? bytesToFloat(data, indices, byteOrder, 'f64') : null
  }
}

/**
 * 规则转换的区间解析：
 * - 起点越界 / 长度非正 → null（单元格显示 —）；
 * - 区间部分超出帧长度时钳制到剩余字节（浮点会因长度不满足 4/8 再显示 —）。
 */
function resolveRuleIndices(
  data: ArrayLike<number>,
  start: number,
  length: number
): number[] | null {
  if (length <= 0 || start < 0 || start >= data.length) return null
  const len = Math.min(length, data.length - start)
  return rangeIndices(start, len)
}

/**
 * 按一张浮点卡片的规则转换一帧（调用方负责按帧 ID 选中规则）：
 * 区间非法 → —；区间长度不满足精度要求（自动模式需恰好 4/8 字节）→ —。
 */
export function convertFloatRule(frame: CanFrame, rule: TrackedConversionRule): string {
  const indices = resolveRuleIndices(frame.data, rule.rangeStart, rule.rangeLength)
  if (indices === null) return '—'
  const value = bytesToFloat(frame.data, indices, rule.byteOrder, rule.precision)
  return value === null ? '—' : formatFloat(value)
}

/**
 * 按一张整数卡片的规则转换一帧（调用方负责按帧 ID 选中规则）：
 * 支持 1~8 字节、有符号二补码；区间非法时为 —。
 */
export function convertIntRule(frame: CanFrame, rule: TrackedConversionRule): string {
  const indices = resolveRuleIndices(frame.data, rule.rangeStart, rule.rangeLength)
  if (indices === null) return '—'
  const value = bytesToInteger(frame.data, indices, rule.byteOrder, rule.sign === 'signed')
  return value === null ? '—' : value.toString()
}

/** 按卡片当前选择的 kind 派发浮点 / 整数转换，供卡片结果与表格列共用 */
export function convertRule(frame: CanFrame, rule: TrackedConversionRule): string {
  return rule.kind === 'float' ? convertFloatRule(frame, rule) : convertIntRule(frame, rule)
}
