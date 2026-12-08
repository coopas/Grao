import { app, BrowserWindow, dialog, Menu, powerMonitor, session, shell } from 'electron'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { startAutoBackupTimer } from './backup/auto'
import { createDataHost, type DataHost } from './data-host'
import { startDayWatch, type DayWatch } from './day-watch'
import { atRiskDetail, registerIpc, type BackupUi } from './ipc'
import { appMenuTemplate } from './app-menu'
import { artRoot, registerArtProtocol, registerArtScheme } from './art-protocol'
import { TITLE_BAR_COLOR, titleBarOverlay } from './title-bar'

// Capturas de desenvolvimento (GRAO_SHOTS=<pasta>, roteiro em GRAO_SHOTS_FLOW). Só existem no
// build de desenvolvimento: com `import.meta.env.DEV` falso o import some do pacote final.
const SHOTS_DIR = import.meta.env.DEV && !app.isPackaged ? process.env['GRAO_SHOTS'] || null : null
const SHOTS_FLOW = import.meta.env.DEV ? process.env['GRAO_SHOTS_FLOW'] : undefined
const devShots = import.meta.env.DEV && SHOTS_DIR ? import('./dev-shots') : null
// GRAO_SHOTS_HIDDEN=1: a janela nunca aparece (nem rouba o foco); as capturas saem de
// `capturePage` e os cliques são feitos no próprio DOM. Para conferir com o computador em uso.
const SHOTS_HIDDEN = import.meta.env.DEV && SHOTS_DIR !== null && process.env['GRAO_SHOTS_HIDDEN'] === '1'

// Pasta de dados alternativa (testes e verificações), para não tocar nos dados reais. Só fora do
// pacote: o app instalado sempre usa a pasta de dados de verdade, seja qual for o ambiente.
// Precisa ser definida antes de qualquer uso de `userData`, inclusive do bloqueio de instância única.
if (!app.isPackaged && process.env['GRAO_USER_DATA']) app.setPath('userData', process.env['GRAO_USER_DATA'])

const RENDERER_FILE = join(__dirname, '../renderer/index.html')
// O servidor de desenvolvimento só vale fora do pacote: o app instalado sempre carrega (e só
// confia em) o próprio index.html, mesmo que ELECTRON_RENDERER_URL esteja no ambiente.
const appOrigin = {
  devUrl: app.isPackaged ? undefined : process.env['ELECTRON_RENDERER_URL'],
  fileUrl: pathToFileURL(RENDERER_FILE).href
}

let host: DataHost | null = null
let stopAutoBackup: (() => void) | null = null
let dayWatch: DayWatch | null = null
/** Aviso de virada do dia para o renderizador (mesmo nome no preload). */
const DAY_CHANGED = 'grao:day-changed'

/**
 * Virada do dia com o app aberto: gera as cobranças do dia novo (o DataHost não gera com o banco fechado,
 * trocando ou em recuperação) e avisa a janela. O renderizador só relê se o `useToday` dele ainda não tiver
 * virado (as leituras também geram antes), então o aviso e o relógio de lá não releem duas vezes.
 */
function watchDay(data: DataHost): void {
  dayWatch = startDayWatch((today) => {
    data.generate()
    const win = mainWindow
    if (win && !win.isDestroyed()) win.webContents.send(DAY_CHANGED, today)
  })
  // Computador acordando ou tela destravada: confere na hora (o relógio do timer pode ter parado no sono).
  powerMonitor.on('resume', dayWatch.check)
  powerMonitor.on('unlock-screen', dayWatch.check)
}

function stopDayWatch(): void {
  if (!dayWatch) return
  powerMonitor.removeListener('resume', dayWatch.check)
  powerMonitor.removeListener('unlock-screen', dayWatch.check)
  dayWatch()
  dayWatch = null
}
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

/**
 * Ícone da janela e da barra de tarefas. No app empacotado o Windows usa o do .exe (build/icon.ico);
 * em desenvolvimento, o mesmo .ico se já foi gerado, senão a arte original.
 */
function windowIcon(): string | undefined {
  if (app.isPackaged) return undefined
  const ico = join(app.getAppPath(), 'build', 'icon.ico')
  return existsSync(ico) ? ico : join(artRoot(), 'logo', 'app-icon.png')
}

/**
 * Conferência de rede (só no build de desenvolvimento, com GRAO_NET_LOG=1): registra no terminal
 * toda requisição que a janela fizer. Num build com `--mode development` carregado de arquivo,
 * só devem aparecer `file:`, `grao-art:` e `data:`.
 */
function logRequests(): void {
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    console.log(`rede: ${details.method} ${details.url.slice(0, 160)}`)
    callback({})
  })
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
    titleBarOverlay: titleBarOverlay(),
    icon: windowIcon(),
    webPreferences: {
      preload: join(__dirname, '../preload/index.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      // Capturas escondidas: renderização fora da tela, sem janela nem foco, mas com quadros de
      // verdade (animações e requestAnimationFrame andam, ao contrário de uma janela só oculta).
      ...(SHOTS_HIDDEN ? { offscreen: true } : {})
    }
  })

  win.once('ready-to-show', () => {
    if (!SHOTS_HIDDEN) win.show()
  })
  if (devShots && SHOTS_DIR)
    win.webContents.once('did-finish-load', () =>
      devShots.then((m) => m.runShotFlow(win, SHOTS_DIR, SHOTS_FLOW)).catch((e) => console.error('capturas:', e))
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
if (SHOTS_DIR) app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion')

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
    .then(async () => {
      // Se o banco não abrir, `status()` guarda o motivo e a janela mostra só a tela de recuperação.
      const data = createDataHost(app.getPath('userData'))
      data.start()
      host = data
      stopAutoBackup = startAutoBackupTimer(() => data.autoBackup())
      watchDay(data)
      // Só no roteiro de capturas "recuperacao-risco": mostra o aviso de uma troca que estragou o
      // arquivo (que, de verdade, só aparece depois de falhas de disco que não dá para provocar).
      if (import.meta.env.DEV && SHOTS_DIR && SHOTS_FLOW === 'recuperacao-risco') (await devShots)?.markAtRiskForShots(data, atRiskDetail)
      const failed = data.status()
      if (failed) console.error(`banco: ${failed.reason}: ${failed.detail}`)
      const ui = devShots && SHOTS_FLOW?.match(/^(backup|recuperacao)/) ? (await devShots).devBackupUi(nativeUi) : nativeUi
      const menu = appMenuTemplate(process.platform, app.isPackaged)
      if (menu !== undefined) Menu.setApplicationMenu(menu && Menu.buildFromTemplate(menu))
      registerIpc(data, ui, () => mainWindow, appOrigin)
      registerArtProtocol()
      if (import.meta.env.DEV && process.env['GRAO_NET_LOG']) logRequests()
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
    stopAutoBackup?.()
    stopDayWatch()
    // A cópia do dia, se ainda faltar (app aberto desde ontem, ou dados criados hoje no primeiro
    // uso). Síncrona: a saída espera só a própria cópia; uma falha é registrada e ignorada.
    host?.autoBackup()
    host?.close()
    host = null
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
}
