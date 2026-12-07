import { app, BrowserWindow } from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Db } from './db/connection'
import { registerIpc } from './ipc'
import { startup } from './startup'
import { registerArtProtocol, registerArtScheme } from './art-protocol'
import { runShots, shotsDir } from './dev-shots'
import { runConfiguracoesShots } from './dev-shots-configuracoes'
import { runContasShots } from './dev-shots-contas'
import { runLancamentosShots } from './dev-shots-lancamentos'
import { runInicioShots } from './dev-shots-inicio'

// Mesma cor de --bg-top em src/renderer/styles/tokens.css: a faixa dos controles
// nativos tem de se fundir com o topo do fundo do app.
const TITLE_BAR_COLOR = '#bdbec2'

// Pasta de dados alternativa (testes e verificações), para não tocar nos dados reais.
// Precisa ser definida antes de qualquer uso de `userData`, inclusive do bloqueio de instância única.
if (process.env['GRAO_USER_DATA']) app.setPath('userData', process.env['GRAO_USER_DATA'])

const RENDERER_FILE = join(__dirname, '../renderer/index.html')
const appOrigin = { devUrl: process.env['ELECTRON_RENDERER_URL'], fileUrl: pathToFileURL(RENDERER_FILE).href }

let db: Db | null = null
let mainWindow: BrowserWindow | null = null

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
  const flow = process.env['GRAO_SHOTS_FLOW']
  if (shots)
    win.webContents.once('did-finish-load', () =>
      (flow === 'configuracoes'
        ? runConfiguracoesShots(win, shots)
        : flow?.startsWith('contas')
        ? runContasShots(win, shots, flow)
        : flow?.startsWith('lancamentos')
          ? runLancamentosShots(win, shots, flow)
          : flow?.startsWith('inicio')
            ? runInicioShots(win, shots, flow)
            : runShots(win, shots)
      ).catch((e) => console.error('capturas:', e))
    )
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (event) => event.preventDefault())

  if (appOrigin.devUrl) {
    void win.loadURL(appOrigin.devUrl)
  } else {
    void win.loadFile(RENDERER_FILE)
  }
  mainWindow = win
  win.on('closed', () => { if (mainWindow === win) mainWindow = null })
  return win
}

registerArtScheme()

// Capturas de desenvolvimento: com a janela encoberta por outra, o Windows avisa o Chromium,
// que para de desenhar e a captura devolve um quadro velho. Só com GRAO_SHOTS.
if (shotsDir()) app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion')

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
    const started = startup(app.getPath('userData'), new Date())
    if (!started.ok) {
      // A recuperação de falhas entra na Tarefa 13.
      console.error(`banco: ${started.reason}: ${started.detail}`)
      app.quit()
      return
    }
    db = started.db
    registerIpc(() => db!, () => mainWindow, appOrigin)
    registerArtProtocol()
    createWindow()
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })

  app.on('will-quit', () => {
    db?.close()
    db = null
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
}
