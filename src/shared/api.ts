import type {
  CanFrame,
  CanFrameInput,
  ConnectOptions,
  DriverDescriptor,
  RecordStartResult,
  SerialPortInfo
} from './can'

/**
 * preload 通过 contextBridge 暴露给 window.canAPI 的契约。
 * 渲染层只面向此接口编程，不直接接触 Node/Electron。
 */
export interface CanApi {
  listDrivers(): Promise<DriverDescriptor[]>
  listPorts(): Promise<SerialPortInfo[]>
  connect(options: ConnectOptions): Promise<void>
  disconnect(): Promise<void>
  send(frame: CanFrameInput): Promise<void>
  startRecord(filePath?: string): Promise<RecordStartResult>
  stopRecord(): Promise<{ recording: boolean }>
  /** 订阅主进程批量上送的帧（32ms 聚合），返回取消订阅函数 */
  onFrames(callback: (frames: CanFrame[]) => void): () => void
}
