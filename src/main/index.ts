import { app, BrowserWindow } from 'electron'
import { join } from 'node:path'
import { openDb } from './db/connection'
import { registerArtProtocol, registerArtScheme } from './art-protocol'
import { runShots, shotsDir } from './dev-shots'

// Mesma cor de --bg-top em src/renderer/styles/tokens.css: a faixa dos controles
// nativos tem de se fundir com o topo do fundo do app.
const TITLE_BAR_COLOR = '#bdbec2'

function checkSqlite(): void {
  const db = openDb(':memory:')
  const row = db.get<{ v: string }>('SELECT sqlite_version() AS v')
  console.log(`sqlite ok ${row?.v}`)
  db.close()
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 1040,
    minHeight: 680,
    show: false,
    backgroundColor: TITLE_BAR_COLOR,
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: TITLE_BAR_COLOR, symbolColor: '#232326', height: 36 },
    webPreferences: {
      preload: join(__dirname, '../preload/index.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  })

  win.once('ready-to-show', () => win.show())
  const shots = shotsDir()
  if (shots) win.webContents.once('did-finish-load', () => runShots(win, shots).catch((e) => console.error('capturas:', e)))
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (event) => event.preventDefault())

  if (process.env['ELECTRON_RENDERER_URL']) {
    void win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'))
  }
  return win
}

registerArtScheme()

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    const [win] = BrowserWindow.getAllWindows()
    if (win) {
      if (win.isMinimized()) win.restore()
      win.focus()
    }
  })

  void app.whenReady().then(() => {
    checkSqlite()
    registerArtProtocol()
    createWindow()
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
}
