import { app, BrowserWindow, shell } from 'electron'
import { join } from 'node:path'
import { CanBus } from './can/CanBus'
import { registerIpcHandlers } from './ipc'

const bus = new CanBus()
registerIpcHandlers(bus)

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1120,
    minHeight: 720,
    backgroundColor: '#0f1420',
    title: 'CAN Studio',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })

  // 外链交给系统浏览器，不在应用内开新窗口
  win.webContents.setWindowOpenHandler((details) => {
    void shell.openExternal(details.url)
    return { action: 'deny' }
  })

  // electron-vite dev 时注入 dev server URL；打包后加载本地文件
  if (process.env['ELECTRON_RENDERER_URL']) {
    void win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

app.whenReady().then(() => {
  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', async () => {
  await bus.disconnect().catch(() => undefined)
  await bus.recorder.stop().catch(() => undefined)
  if (process.platform !== 'darwin') app.quit()
})
