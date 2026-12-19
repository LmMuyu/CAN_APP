import { dialog, ipcMain } from 'electron'
import type { CanBus } from './can/CanBus'

/** 注册主进程全部 IPC handler；通道名与 preload 中使用的字符串保持一致 */
export function registerIpcHandlers(bus: CanBus): void {
  ipcMain.handle('can:list-drivers', () => bus.listDrivers())
  ipcMain.handle('can:list-ports', () => bus.listPorts())
  ipcMain.handle('can:connect', (_event, options) => bus.connect(options))
  ipcMain.handle('can:disconnect', () => bus.disconnect())
  ipcMain.handle('can:send', (_event, frame) => bus.send(frame))

  ipcMain.handle('record:start', async (_event, filePath?: string) => {
    let targetPath = filePath

    if (!targetPath) {
      const stamp = new Date()
      const pad = (n: number) => String(n).padStart(2, '0')
      const defaultName =
        `can-log-${stamp.getFullYear()}${pad(stamp.getMonth() + 1)}${pad(stamp.getDate())}` +
        `-${pad(stamp.getHours())}${pad(stamp.getMinutes())}${pad(stamp.getSeconds())}.csv`

      const result = await dialog.showSaveDialog({
        title: '保存 CAN 记录为 CSV',
        defaultPath: defaultName,
        filters: [{ name: 'CSV 文件', extensions: ['csv'] }]
      })
      if (result.canceled || !result.filePath) return { recording: false }
      targetPath = result.filePath
    }

    bus.recorder.start(targetPath)
    return { recording: true, filePath: targetPath }
  })

  ipcMain.handle('record:stop', async () => {
    await bus.recorder.stop()
    return { recording: false }
  })
}
