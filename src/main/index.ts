import { app, BrowserWindow, dialog, shell } from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createDataHost, type DataHost } from './data-host'
import { registerIpc, type BackupUi } from './ipc'
import { registerArtProtocol, registerArtScheme } from './art-protocol'
import { runShots, shotsDir } from './dev-shots'
import { runConfiguracoesShots } from './dev-shots-configuracoes'
import { runContasShots } from './dev-shots-contas'
import { runLancamentosShots } from './dev-shots-lancamentos'
import { runInicioShots } from './dev-shots-inicio'
import { devBackupUi, runBackupShots } from './dev-shots-backup'

// Mesma cor de --bg-top em src/renderer/styles/tokens.css: a faixa dos controles
// nativos tem de se fundir com o topo do fundo do app.
const TITLE_BAR_COLOR = '#bdbec2'

// Pasta de dados alternativa (testes e verificações), para não tocar nos dados reais.
// Precisa ser definida antes de qualquer uso de `userData`, inclusive do bloqueio de instância única.
if (process.env['GRAO_USER_DATA']) app.setPath('userData', process.env['GRAO_USER_DATA'])

const RENDERER_FILE = join(__dirname, '../renderer/index.html')
const appOrigin = { devUrl: process.env['ELECTRON_RENDERER_URL'], fileUrl: pathToFileURL(RENDERER_FILE).href }

let host: DataHost | null = null
let mainWindow: BrowserWindow | null = null

/** Diálogos nativos do backup, presos à janela do app. */
const nativeUi: BackupUi = {
  async chooseSavePath(kind, suggestedName) {
    const options = {
      title: kind === 'backup' ? 'Exportar backup' : 'Exportar CSV',
      defaultPath: join(app.getPath('documents'), suggestedName),
      filters: kind === 'backup' ? [{ name: 'Backup do Grão', extensions: ['grao'] }] : [{ name: 'Planilha CSV', extensions: ['csv'] }]
    }
    const r = mainWindow ? await dialog.showSaveDialog(mainWindow, options) : await dialog.showSaveDialog(options)
    return r.canceled || !r.filePath ? null : r.filePath
  },
  async chooseBackupFile() {
    const options = {
      title: 'Importar backup',
      defaultPath: app.getPath('documents'),
      properties: ['openFile' as const],
      filters: [{ name: 'Backup do Grão', extensions: ['grao'] }, { name: 'Todos os arquivos', extensions: ['*'] }]
    }
    const r = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options)
    return r.canceled || r.filePaths.length === 0 ? null : r.filePaths[0]
  },
  async openFolder(path) {
    const error = await shell.openPath(path)
    if (error) console.error('pasta dos dados:', error)
  },
  reload() {
    // Um instante para a resposta da chamada chegar antes de a página sumir.
    setTimeout(() => mainWindow?.webContents.reload(), 250)
  }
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
  const flow = process.env['GRAO_SHOTS_FLOW']
  if (shots)
    win.webContents.once('did-finish-load', () =>
      (flow === 'configuracoes'
        ? runConfiguracoesShots(win, shots)
        : flow?.startsWith('backup') || flow?.startsWith('recuperacao')
        ? runBackupShots(win, shots, flow)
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

  void app
    .whenReady()
    .then(() => {
      // Se o banco não abrir, `status()` guarda o motivo e a janela mostra só a tela de recuperação.
      const data = createDataHost(app.getPath('userData'))
      data.start()
      host = data
      const failed = data.status()
      if (failed) console.error(`banco: ${failed.reason}: ${failed.detail}`)
      const shots = shotsDir()
      const ui = shots && process.env['GRAO_SHOTS_FLOW']?.match(/^(backup|recuperacao)/) ? devBackupUi(nativeUi) : nativeUi
      registerIpc(data, ui, () => mainWindow, appOrigin)
      registerArtProtocol()
      createWindow()
      app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) createWindow()
      })
    })
    .catch((e) => {
      // Último recurso: nunca deixar o app vivo e sem janela.
      console.error('abertura:', e)
      dialog.showErrorBox('O Grão não conseguiu abrir', 'Algo inesperado aconteceu ao abrir o app. Seus dados não foram apagados. Feche e abra o Grão de novo.')
      app.quit()
    })

  app.on('will-quit', () => {
    host?.close()
    host = null
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
}
