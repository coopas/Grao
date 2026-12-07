import { app, type BrowserWindow } from 'electron'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { BackupUi } from './ipc'

// Roteiros de capturas do backup e da recuperação (só em desenvolvimento, com GRAO_SHOTS e
// GRAO_SHOTS_FLOW=backup | recuperacao | recuperacao-vazia). Usam o banco de GRAO_USER_DATA:
// aponte sempre para uma pasta descartável.
//
// Os diálogos nativos de abrir e salvar não podem ser clicados por script: nestes roteiros (e só
// neles) o processo principal troca os diálogos por respostas definidas aqui, apontando para
// GRAO_DEV_FILES (pasta descartável dos arquivos exportados e importados).
//
//   backup             pasta vazia. Cria conta e lançamentos pela interface, exporta, exclui um
//                      lançamento, importa e confere que voltou; tenta importar um .jpg renomeado;
//                      exporta o CSV.
//   backup-abrir       só abre (a cópia automática do dia é feita na abertura), registra e fecha.
//   recuperacao        grao.db sobrescrito com texto, com cópias automáticas: restaura a mais recente.
//   recuperacao-vazia  grao.db sobrescrito com texto, sem cópias: "Começar do zero".

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const SIZES: [number, number][] = [
  [1280, 820],
  [1040, 680]
]

function within<T>(promise: Promise<T>, ms = 5000): Promise<T | undefined> {
  return Promise.race([promise.catch(() => undefined), wait(ms).then(() => undefined)])
}

/** Respostas dos diálogos falsos; o roteiro preenche antes de clicar. */
const answers: { save: string | null; open: string | null } = { save: null, open: null }

/** Diálogos trocados por respostas do roteiro; abrir a pasta só registra (não abre o Explorer). */
export function devBackupUi(real: BackupUi): BackupUi {
  return {
    chooseSavePath: async () => {
      const path = answers.save
      answers.save = null
      return path
    },
    chooseBackupFile: async () => {
      const path = answers.open
      answers.open = null
      return path
    },
    openFolder: async (path) => console.log(`[t13] abrir a pasta: ${path}`),
    reload: () => real.reload()
  }
}

const log = (msg: string) => console.log(`[t13] ${msg}`)

export async function runBackupShots(win: BrowserWindow, dir: string, flow: string): Promise<void> {
  mkdirSync(dir, { recursive: true })
  win.webContents.setBackgroundThrottling(false)
  win.setAlwaysOnTop(true)
  win.focus()
  const js = <T = unknown>(code: string, ms?: number) => within(win.webContents.executeJavaScript(code, true) as Promise<T>, ms)
  const clickText = (selector: string, text: string) =>
    js(`[...document.querySelectorAll(${JSON.stringify(selector)})].find(e => e.textContent.trim().startsWith(${JSON.stringify(text)}))?.click()`)
  const clickLabel = (label: string) => js(`document.querySelector('[aria-label=${JSON.stringify(label)}]')?.click()`)
  const fill = (selector: string, value: string) =>
    js(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)})
      if (!el) return
      el.focus()
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(value)})
      el.dispatchEvent(new Event('input', { bubbles: true }))
    })()`)
  const key = (keyCode: string, modifiers: ('control' | 'shift')[] = []) => {
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers })
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers })
  }
  const shot = async (name: string, settle = 900) => {
    await wait(settle)
    await within(win.webContents.executeJavaScript('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))', true), 2000)
    for (let attempt = 0; attempt < 3; attempt++) {
      win.webContents.invalidate()
      const image = await within(win.webContents.capturePage(), 3000)
      if (image) {
        writeFileSync(join(dir, `${name}.png`), image.toPNG())
        return
      }
    }
    console.error(`capturas: ${name} não capturada`)
  }
  const bothSizes = async (name: string, settle = 900) => {
    for (const [w, h] of SIZES) {
      if (win.isMaximized()) win.unmaximize()
      win.setSize(w, h)
      await shot(`t13-${name}-${w}x${h}`, settle)
    }
    win.setSize(SIZES[0][0], SIZES[0][1])
  }
  const dialog = '[role="dialog"][aria-labelledby]'
  const openPicker = (index: number) => js(`document.querySelectorAll('${dialog} button[aria-haspopup="listbox"]')[${index}]?.click()`)
  /** Descrições dos lançamentos gravados, lidas pela mesma ponte que as telas usam. */
  const descriptions = () =>
    js<string[]>(`window.grao.transactions.list({ limit: 500 }).then(r => r.rows.map(t => t.description))`)
  const dataDir = app.getPath('userData')
  /** Espera a recarga que o processo principal faz depois de trocar o banco. */
  const reloaded = () =>
    within(new Promise<void>((resolve) => win.webContents.once('did-finish-load', () => resolve())), 10000).then(() => wait(1500))

  win.webContents.on('did-start-loading', () => log('a janela recarregou'))
  win.setSize(SIZES[0][0], SIZES[0][1])
  await js(`localStorage.setItem('grao.sidebar', 'open')`)
  await wait(800)

  if (flow === 'backup-abrir') {
    log(`lançamentos: ${JSON.stringify(await descriptions())}`)
    log(`backups: ${readdirSync(join(dataDir, 'backups')).join(', ')}`)
    app.quit()
    return
  }

  if (flow === 'recuperacao' || flow === 'recuperacao-vazia') {
    const name = flow === 'recuperacao' ? 'recuperacao-com-copias' : 'recuperacao-sem-copias'
    log(`arquivos antes: ${readdirSync(dataDir).join(', ')}`)
    await bothSizes(name, 1200)
    const done = reloaded()
    if (flow === 'recuperacao') {
      await clickText('button', 'Restaurar esta cópia')
      await wait(600)
      await bothSizes('recuperacao-confirmar', 500)
      await clickText(`${dialog} button`, 'Restaurar esta cópia')
    } else {
      await clickText('button', 'Começar do zero')
      await wait(600)
      await bothSizes('recuperacao-zero-confirmar', 500)
      await clickText(`${dialog} button`, 'Começar do zero')
    }
    await done // o processo principal recarrega a janela
    const status = await js(`window.grao.recovery.status()`)
    log(`depois: status da recuperação = ${JSON.stringify(status)}`)
    log(`depois: lançamentos = ${JSON.stringify(await descriptions())}`)
    log(`arquivos depois: ${readdirSync(dataDir).join(', ')}`)
    for (const f of readdirSync(dataDir).filter((f) => f.startsWith('corrompido-'))) {
      log(`${f}: ${JSON.stringify(readFileSync(join(dataDir, f), 'utf8').slice(0, 40))}`)
    }
    await clickLabel('Lançamentos')
    await bothSizes(`${name}-depois`, 1200)
    app.quit()
    return
  }

  // ---- backup ----
  const files = process.env['GRAO_DEV_FILES']
  if (!files) throw new Error('GRAO_DEV_FILES precisa apontar para uma pasta descartável')
  mkdirSync(files, { recursive: true })

  // Uma conta e três lançamentos pela interface.
  await clickLabel('Contas')
  await wait(800)
  await clickText('button', 'Nova conta')
  await wait(700)
  await fill(`${dialog} input[type="text"]:not([inputmode])`, 'Nubank')
  await clickText(`${dialog} [role="radio"]`, 'Conta corrente')
  await fill(`${dialog} input[inputmode="decimal"]`, '1.000,00')
  await wait(200)
  await clickText(`${dialog} button[type="submit"]`, 'Criar conta')
  await wait(1200)
  for (const [amount, description, category] of [
    ['86,40', 'Mercado da semana', 'Mercado'],
    ['32,90', 'Almoço no café', 'Restaurante'],
    ['12,50', 'Pão de queijo; "promoção"', 'Delivery']
  ]) {
    key('N', ['control'])
    await wait(700)
    await fill(`${dialog} input[inputmode="decimal"]`, amount)
    await fill(`${dialog} input[placeholder^="Ex.:"]:not([maxlength])`, description)
    await openPicker(0)
    await wait(250)
    await clickText(`${dialog} [role="option"]`, 'Nubank')
    await wait(150)
    await openPicker(1)
    await wait(250)
    await clickText(`${dialog} [role="option"]`, category)
    await wait(150)
    await clickText(`${dialog} button[type="submit"]`, 'Lançar')
    await wait(1000)
  }
  log(`lançamentos criados: ${JSON.stringify(await descriptions())}`)

  // Tela Backup.
  await clickLabel('Configurações')
  await wait(900)
  await clickText('[role="radio"]', 'Backup')
  await bothSizes('backup', 6500) // o aviso do último lançamento some antes

  // Exportar.
  const backupFile = join(files, 'grao-backup-teste.grao')
  answers.save = backupFile
  await clickText('button', 'Exportar backup')
  await wait(1500)
  log(`exportado: ${backupFile} existe=${existsSync(backupFile)} (${existsSync(backupFile) ? readFileSync(backupFile).length : 0} bytes)`)
  await bothSizes('exportado-aviso', 300)

  // Excluir um lançamento pela lista.
  await clickLabel('Lançamentos')
  await wait(1200)
  await js(`document.querySelector('[aria-label="Excluir Mercado da semana"]')?.click()`)
  await wait(1200)
  log(`depois de excluir: ${JSON.stringify(await descriptions())}`)

  // Importar o backup: resumo, confirmação, recarga.
  await clickLabel('Configurações')
  await wait(900)
  await clickText('[role="radio"]', 'Backup')
  await wait(700)
  answers.open = backupFile
  await clickText('button', 'Importar backup')
  await wait(800)
  await bothSizes('importar-resumo', 500)
  const afterImport = reloaded()
  await clickText(`${dialog} button`, 'Substituir meus dados')
  await afterImport
  log(`depois de importar: ${JSON.stringify(await descriptions())}`)
  log(`backups: ${readdirSync(join(dataDir, 'backups')).join(', ')}`)
  await clickLabel('Lançamentos')
  await bothSizes('depois-de-importar', 1500)

  // Um .jpg renomeado para .grao é recusado.
  const jpg = join(files, 'foto.grao')
  writeFileSync(jpg, Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]), Buffer.from('JFIF\0'), Buffer.alloc(2000, 0x37)]))
  await clickLabel('Configurações')
  await wait(900)
  await clickText('[role="radio"]', 'Backup')
  await wait(700)
  answers.open = jpg
  await clickText('button', 'Importar backup')
  await wait(800)
  log(`recusa: ${await js<string>(`document.querySelector('${dialog} [role="alert"]')?.textContent ?? '(sem mensagem)'`)}`)
  await bothSizes('recusa', 500)
  await clickText(`${dialog} button`, 'Fechar')
  await wait(500)

  // CSV.
  const csvFile = join(files, 'lancamentos.csv')
  answers.save = csvFile
  await clickText('button', 'Exportar CSV')
  await wait(1200)
  if (existsSync(csvFile)) {
    const csv = readFileSync(csvFile)
    log(`csv: BOM=${csv[0] === 0xef && csv[1] === 0xbb && csv[2] === 0xbf}`)
    for (const line of csv.toString('utf8').slice(1).split('\r\n').filter(Boolean)) log(`csv| ${line}`)
  } else {
    log('csv: não gravado')
  }

  // Restaurar uma cópia automática: confirmação.
  await clickText('button[aria-label^="Restaurar a cópia de"]', 'Restaurar')
  await wait(600)
  await bothSizes('restaurar-confirmar', 500)
  await clickText(`${dialog} button`, 'Cancelar')
  await wait(400)
  app.quit()
}
