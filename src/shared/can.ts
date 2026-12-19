/**
 * CAN / CAN FD 相关的跨进程共享类型。
 * 主进程、preload、渲染进程共同引用，保证 IPC 载荷契约一致。
 */

export type CanDirection = 'rx' | 'tx'

/** 一帧 CAN 报文（经典 CAN 数据域最长 8 字节，CAN FD 最长 64 字节） */
export interface CanFrame {
  /** 原始数值 ID（11 位标准帧 / 29 位扩展帧） */
  id: number
  extended: boolean
  /** 是否为 CAN FD 帧 */
  fd: boolean
  /** CAN FD 位速率切换（数据段使用 dataBaud） */
  brs?: boolean
  /** 数据长度码对应的实际字节数 */
  dlc: number
  data: number[]
  /** 主进程打戳的毫秒时间戳 */
  ts: number
  direction: CanDirection
  channel?: number
}

/** 发送时由界面提供的帧内容 */
export type CanFrameInput = Pick<CanFrame, 'id' | 'extended' | 'fd' | 'data'> &
  Partial<Pick<CanFrame, 'brs' | 'dlc' | 'channel'>>

export interface SerialPortInfo {
  path: string
  manufacturer?: string
  serialNumber?: string
  vendorId?: string
  productId?: string
}

export type DriverKind = 'virtual' | 'slcan'

export interface DriverDescriptor {
  id: string
  label: string
  kind: DriverKind
  /** 是否需要选择串口 */
  needsSerialPort: boolean
  /** 当前驱动/硬件链路是否支持 CAN FD */
  supportsFd: boolean
  note: string
}

export interface ConnectOptions {
  driverId: string
  /** 串口路径，如 COM3 */
  path?: string
  /** USB-CAN 串口模块的 COM 口波特率 */
  serialBaud?: number
  /** CAN 仲裁段波特率，如 500000 */
  canBaud?: number
  /** CAN FD 数据段波特率，如 2000000 */
  dataBaud?: number
  fd?: boolean
}

export interface RecordStartResult {
  recording: boolean
  filePath?: string
}
