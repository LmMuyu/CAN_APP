import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import type { CanApi } from '../shared/api'
import type {
  CanFrame,
  CanFrameInput,
  ConnectOptions,
  DriverDescriptor,
  RecordStartResult,
  SerialPortInfo
} from '../shared/can'

/**
 * 预加载脚本：唯一允许接触 Electron API 的桥接层。
 * 渲染进程通过 window.canAPI 调用，contextIsolation 开启、Node 集成关闭。
 */
const api: CanApi = {
  listDrivers: (): Promise<DriverDescriptor[]> => ipcRenderer.invoke('can:list-drivers'),
  listPorts: (): Promise<SerialPortInfo[]> => ipcRenderer.invoke('can:list-ports'),
  connect: (options: ConnectOptions): Promise<void> => ipcRenderer.invoke('can:connect', options),
  disconnect: (): Promise<void> => ipcRenderer.invoke('can:disconnect'),
  send: (frame: CanFrameInput): Promise<void> => ipcRenderer.invoke('can:send', frame),
  startRecord: (filePath?: string): Promise<RecordStartResult> =>
    ipcRenderer.invoke('record:start', filePath),
  stopRecord: (): Promise<{ recording: boolean }> => ipcRenderer.invoke('record:stop'),
  onFrames: (callback: (frames: CanFrame[]) => void): (() => void) => {
    const listener = (_event: IpcRendererEvent, frames: CanFrame[]): void => {
      callback(frames)
    }
    ipcRenderer.on('can:frames', listener)
    return () => ipcRenderer.removeListener('can:frames', listener)
  }
}

contextBridge.exposeInMainWorld('canAPI', api)
