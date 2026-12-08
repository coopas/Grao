import { app, type BrowserWindow } from 'electron'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DataHost } from './data-host'
import type { BackupUi } from './ipc'

// Roteiros de capturas do backup e da recuperação (só em desenvolvimento, com GRAO_SHOTS e
// GRAO_SHOTS_FLOW=...). Usam o banco de GRAO_USER_DATA: aponte sempre para uma pasta descartável.
// Com GRAO_SHOTS_HIDDEN=1 a janela nunca aparece: nada de teclado nem mouse de verdade, só cliques
// no próprio DOM (`element.click()`) e capturas por `capturePage`.
//
// Os diálogos nativos de abrir e salvar não podem ser clicados por script: nestes roteiros (e só
// neles) o processo principal troca os diálogos por respostas definidas aqui, apontando para
// GRAO_DEV_FILES (pasta descartável dos arquivos exportados e importados).
//
//   backup               pasta vazia. Cria conta e lançamentos pela ponte, exporta, exclui um
//                        lançamento pela lista, importa e confere que voltou; tenta importar um .jpg
//                        renomeado; exporta o CSV.
//   backup-abrir         reabre (a cópia automática do dia é feita na abertura) e captura a aba Backup
//                        com a lista e a confirmação de restaurar.
//   recuperacao          grao.db estragado, com cópias: restaura a mais recente e confere os dados.
//   recuperacao-vazia    grao.db estragado, sem cópias: "Começar do zero".
//   recuperacao-ausente  grao.db sumiu, com cópias: captura e restaura.
//   recuperacao-ocupado  grao.db travado por outro processo: captura; depois "Tentar de novo".
//   recuperacao-nova     grao.db de uma versão mais nova: captura a tela e a confirmação.
//   recuperacao-tipos    grao.db estragado, com cópias de vários tipos: só captura.
//   recuperacao-risco    como uma importação que estragou o arquivo (aviso marcado pelo processo
//                        principal antes de abrir a janela): só captura.
//   recuperacao-vazias   grao.db estragado e só cópias vazias: só captura.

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

/** Para outros roteiros: a próxima resposta dos diálogos de salvar e de abrir. */
export function answerDialogs(next: { save?: string | null; open?: string | null }): void {
  if (next.save !== undefined) answers.save = next.save
  if (next.open !== undefined) answers.open = next.open
}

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

/** Roteiro "recuperacao-risco": marca a cópia de antes de importação mais nova como "de logo antes da falha". */
export function markAtRiskForShots(host: DataHost, detail: (e: { stage: 'importacao'; keptAt: string }) => string): void {
  const pre = host.status()?.copies.find((c) => c.kind === 'pre-importacao')
  if (pre) host.markAtRisk(detail({ stage: 'importacao', keptAt: pre.path }), pre.path)
}

/** Conta e três lançamentos pela mesma ponte que as telas usam (sem teclado). */
const SEED = `(async () => {
  const g = window.grao
  const iso = (days) => { const d = new Date(); d.setDate(d.getDate() + days); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') }
  const conta = (await g.accounts.create({ name: 'Nubank', type: 'corrente', initialBalanceCents: 100000 })).value.id
  const cats = await g.categories.list()
  const cat = (name) => cats.find((c) => c.name === name && c.kind === 'despesa').id
  const tx = (o) => g.transactions.create({ kind: 'despesa', status: 'pago', destAccountId: null, notes: '', tags: [], accountId: conta, ...o })
  await tx({ date: iso(-1), amountCents: 8640, categoryId: cat('Mercado'), description: 'Mercado da semana' })
  await tx({ date: iso(-2), amountCents: 3290, categoryId: cat('Restaurante'), description: 'Almoço no café' })
  await tx({ date: iso(0), amountCents: 1250, categoryId: cat('Delivery'), description: 'Pão de queijo; "promoção"' })
})()`

export async function runBackupShots(win: BrowserWindow, dir: string, flow: string): Promise<void> {
  try {
    await runFlow(win, dir, flow)
  } finally {
    app.quit() // nunca deixar uma janela escondida viva se o roteiro quebrar
  }
}

async function runFlow(win: BrowserWindow, dir: string, flow: string): Promise<void> {
  mkdirSync(dir, { recursive: true })
  // Sem janela na frente e sem foco: o Chromium continua desenhando para o capturePage.
  win.webContents.setBackgroundThrottling(false)
  const js = <T = unknown>(code: string, ms?: number) => within(win.webContents.executeJavaScript(code, true) as Promise<T>, ms)
  const clickText = (selector: string, text: string) =>
    js(`[...document.querySelectorAll(${JSON.stringify(selector)})].find(e => e.textContent.trim().startsWith(${JSON.stringify(text)}))?.click()`)
  const clickLabel = (label: string) => js(`document.querySelector('[aria-label=${JSON.stringify(label)}]')?.click()`)
  const shot = async (name: string, settle = 900) => {
    await wait(settle)
    for (let attempt = 0; attempt < 3; attempt++) {
      win.webContents.invalidate()
      const image = await within(win.webContents.capturePage(), 3000)
      if (image && !image.isEmpty()) {
        writeFileSync(join(dir, `${name}.png`), image.toPNG())
        return
      }
      await wait(300)
    }
    console.error(`capturas: ${name} não capturada`)
  }
  const bothSizes = async (name: string, settle = 900) => {
    for (const [w, h] of SIZES) {
      win.setSize(w, h)
      await shot(`t13-${name}-${w}x${h}`, settle)
    }
    win.setSize(SIZES[0][0], SIZES[0][1])
  }
  const dialog = '[role="dialog"][aria-labelledby]'
  /** Descrições dos lançamentos gravados, lidas pela mesma ponte que as telas usam. */
  const descriptions = () =>
    js<string[]>(`window.grao.transactions.list({ limit: 500 }).then(r => r.rows.map(t => t.description))`)
  const dataDir = app.getPath('userData')
  /** Espera a recarga que o processo principal faz depois de trocar o banco. */
  const reloaded = () =>
    within(new Promise<void>((resolve) => win.webContents.once('did-finish-load', () => resolve())), 10000).then(() => wait(1500))
  const openBackupTab = async () => {
    await clickLabel('Configurações')
    await wait(900)
    await clickText('[role="radio"]', 'Backup')
    await wait(900)
  }

  win.webContents.on('did-start-loading', () => log('a janela recarregou'))
  win.setSize(SIZES[0][0], SIZES[0][1])
  await js(`localStorage.setItem('grao.sidebar', 'open')`)
  await wait(800)

  if (flow.startsWith('recuperacao')) {
    const name = flow
    log(`arquivos antes: ${readdirSync(dataDir).filter((f) => /grao|corrompido|anterior/.test(f)).join(', ') || '(nenhum)'}`)
    log(`status: ${JSON.stringify(await js(`window.grao.recovery.status().then(s => s && { reason: s.reason, newerVersion: s.newerVersion, copias: s.copies.map(b => b.kind + ' ' + b.at + ' ' + (b.check.ok ? b.check.info.transactions + ' lanç.' : b.check.reason)) })`))}`)
    await bothSizes(name, 1200)
    const done = reloaded()
    if (flow === 'recuperacao' || flow === 'recuperacao-ausente') {
      await clickText('button', 'Restaurar esta cópia')
      await wait(600)
      await bothSizes(`${name}-confirmar`, 500)
      await clickText(`${dialog} button`, 'Restaurar esta cópia')
    } else if (flow === 'recuperacao-vazia') {
      await clickText('button', 'Começar do zero')
      await wait(600)
      await bothSizes(`${name}-confirmar`, 500)
      await clickText(`${dialog} button`, 'Começar do zero')
    } else if (['recuperacao-tipos', 'recuperacao-risco', 'recuperacao-vazias'].includes(flow)) {
      // Rolada até o fim em cada tamanho (o tamanho muda depois da rolagem, então rola de novo).
      for (const [w, h] of SIZES) {
        win.setSize(w, h)
        await wait(500)
        await js(`document.querySelector('main')?.scrollTo(0, 99999)`)
        await shot(`t13-${name}-rolada-${w}x${h}`, 600)
      }
      return
    } else if (flow === 'recuperacao-nova') {
      await clickText('button', 'Restaurar esta cópia')
      await wait(600)
      await bothSizes(`${name}-confirmar`, 500)
      app.quit()
      return
    } else if (flow === 'recuperacao-ocupado') {
      // O processo que trava o arquivo solta depois de alguns segundos; tenta de novo enquanto isso.
      await clickText('button', 'Tentar de novo')
      await wait(800)
      log(`tentar de novo (travado): ${await js<string>(`document.querySelector('[role="alert"]')?.textContent ?? '(sem aviso)'`)}`)
      await bothSizes(`${name}-ainda`, 300)
      for (let i = 0; i < 30 && existsSync(join(dataDir, 'travado.flag')); i++) await wait(1000)
      await clickText('button', 'Tentar de novo')
    }
    await done
    log(`depois: status = ${JSON.stringify(await js(`window.grao.recovery.status().then(s => s && s.reason)`))}`)
    log(`depois: lançamentos = ${JSON.stringify(await descriptions())}`)
    log(`arquivos depois: ${readdirSync(dataDir).filter((f) => /grao|corrompido|anterior/.test(f)).join(', ')}`)
    for (const f of readdirSync(dataDir).filter((f) => /^(corrompido|anterior)-/.test(f) && f.endsWith('.db'))) {
      log(`${f}: ${JSON.stringify(readFileSync(join(dataDir, f)).toString('utf8').slice(0, 40))}`)
    }
    await clickLabel('Lançamentos')
    await bothSizes(`${name}-depois`, 1200)
    app.quit()
    return
  }

  if (flow === 'backup-abrir') {
    log(`lançamentos: ${JSON.stringify(await descriptions())}`)
    log(`backups: ${readdirSync(join(dataDir, 'backups')).join(', ')}`)
    await openBackupTab()
    await bothSizes('backup', 900)
    await js(`document.querySelector('button[aria-label^="Restaurar a cópia de"]')?.click()`)
    await wait(600)
    await bothSizes('restaurar-confirmar', 500)
    app.quit()
    return
  }

  // ---- backup ----
  const files = process.env['GRAO_DEV_FILES']
  if (!files) throw new Error('GRAO_DEV_FILES precisa apontar para uma pasta descartável')
  mkdirSync(files, { recursive: true })

  await js(SEED, 10000)
  const seeded = reloaded()
  win.webContents.reload() // as telas releem os dados semeados
  await seeded
  log(`lançamentos criados: ${JSON.stringify(await descriptions())}`)

  // Exportar.
  await openBackupTab()
  const backupFile = join(files, 'grao-backup-teste.grao')
  answers.save = backupFile
  await clickText('button', 'Exportar backup')
  await wait(1500)
  log(`exportado: ${backupFile} existe=${existsSync(backupFile)} (${existsSync(backupFile) ? readFileSync(backupFile).length : 0} bytes)`)

  // Exportar para dentro da pasta dos dados: recusado.
  answers.save = join(dataDir, 'backups', 'meu.grao')
  await clickText('button', 'Exportar backup')
  await wait(800)
  log(`exportar para a pasta dos dados: ${await js<string>(`[...document.querySelectorAll('[role="status"] *')].map(e => e.textContent).filter(Boolean).pop() ?? '(sem aviso)'`)}`)

  // Excluir um lançamento pela lista.
  await clickLabel('Lançamentos')
  await wait(1200)
  await js(`document.querySelector('[aria-label="Excluir Mercado da semana"]')?.click()`)
  await wait(1200)
  log(`depois de excluir: ${JSON.stringify(await descriptions())}`)

  // Importar o backup: resumo, confirmação, recarga.
  await openBackupTab()
  answers.open = backupFile
  await clickText('button', 'Importar backup')
  await wait(800)
  await bothSizes('importar-resumo', 500)
  const afterImport = reloaded()
  await clickText(`${dialog} button`, 'Substituir meus dados')
  await afterImport
  log(`depois de importar: ${JSON.stringify(await descriptions())}`)
  log(`backups: ${readdirSync(join(dataDir, 'backups')).join(', ')}`)

  // Um .jpg renomeado para .grao é recusado.
  const jpg = join(files, 'foto.grao')
  writeFileSync(jpg, Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]), Buffer.from('JFIF\0'), Buffer.alloc(2000, 0x37)]))
  await openBackupTab()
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
  app.quit()
}
