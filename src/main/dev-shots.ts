import { app, type BrowserWindow } from 'electron'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { runBackupShots } from './dev-shots-backup'
import { runCartoesShots } from './dev-shots-cartoes'
import { runConfiguracoesShots } from './dev-shots-configuracoes'
import { runContasShots } from './dev-shots-contas'
import { runEntrega2Shots } from './dev-shots-entrega2'
import { runFinalShots } from './dev-shots-final'
import { runFixShots } from './dev-shots-fix'
import { runInicioShots } from './dev-shots-inicio'
import { runLancamentosShots } from './dev-shots-lancamentos'
import { runRevisaoShots } from './dev-shots-revisao'

// Capturas da janela para comparar com as referências. Só em desenvolvimento (o processo
// principal só importa este módulo no build de desenvolvimento) e só com GRAO_SHOTS=<pasta>
// no ambiente:  GRAO_SHOTS=./shots npm run dev
// Grava PNGs nos tamanhos 1280×820 e 1040×680 e fecha o app no fim.

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Um passo travado (captura ou navegação) não pode parar a sequência inteira. */
function within<T>(promise: Promise<T>, ms = 5000): Promise<T | undefined> {
  return Promise.race([promise.catch(() => undefined), wait(ms).then(() => undefined)])
}

/** Escolhe o roteiro pelo GRAO_SHOTS_FLOW; sem ele, o passeio pela casca. */
export function runShotFlow(win: BrowserWindow, dir: string, flow: string | undefined): Promise<void> {
  if (flow === 'tf') return runFixShots(win, dir)
  // Conferência final da entrega 2 (Tarefa 16): antes dos roteiros que começam com os mesmos nomes.
  if (flow?.startsWith('cartoes-final') || flow === 'backup-entrega2') return runEntrega2Shots(win, dir, flow)
  if (flow?.startsWith('revisao')) return runRevisaoShots(win, dir, flow)
  if (flow === 'configuracoes') return runConfiguracoesShots(win, dir)
  if (flow?.startsWith('backup') || flow?.startsWith('recuperacao')) return runBackupShots(win, dir, flow)
  if (flow?.startsWith('contas')) return runContasShots(win, dir, flow)
  if (flow?.startsWith('lancamentos')) return runLancamentosShots(win, dir, flow)
  if (flow?.startsWith('inicio')) return runInicioShots(win, dir, flow)
  if (flow?.startsWith('final')) return runFinalShots(win, dir, flow)
  if (flow?.startsWith('cartoes')) return runCartoesShots(win, dir, flow)
  return runShots(win, dir)
}

export { devBackupUi, markAtRiskForShots } from './dev-shots-backup'

export async function runShots(win: BrowserWindow, dir: string): Promise<void> {
  mkdirSync(dir, { recursive: true })
  // Janela na frente durante as capturas: o teclado simulado e a captura dependem disso.
  // Sem isso o Chromium pausa os quadros com a janela encoberta: animações param
  // no meio e capturePage não volta.
  win.webContents.setBackgroundThrottling(false)
  win.setAlwaysOnTop(true)
  win.focus()
  const js = (code: string) => within(win.webContents.executeJavaScript(code, true))
  const click = (selector: string) => js(`document.querySelector(${JSON.stringify(selector)})?.click()`)
  const key = async (keyCode: string) => {
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode })
    if (keyCode === 'Return') win.webContents.sendInputEvent({ type: 'char', keyCode: '\r' })
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode })
  }
  const shot = async (name: string, settle = 900) => {
    await wait(settle)
    // Logo depois de uma navegação a captura às vezes não volta: força um quadro e tenta de novo.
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
  const navTo = (label: string) => click(`nav[aria-label="Menu"] button[aria-label="${label}"]`)

  const base = win.webContents.getURL().split(/[?#]/)[0]
  const toggle = () => click('button[aria-expanded][aria-label$="menu"]')
  const load = async (query: string, sidebar: 'open' | 'closed' = 'open') => {
    await js(`localStorage.setItem('grao.sidebar', '${sidebar}')`)
    await within(win.loadURL(`${base}?${query}`))
    win.webContents.focus()
    await wait(1200)
  }

  for (const [w, h] of [
    [1280, 820],
    [1040, 680]
  ]) {
    if (win.isMaximized()) win.unmaximize()
    win.setSize(w, h)
    const tag = `${w}x${h}`
    await load('t=' + Date.now())
    await shot(`${tag}-inicio`)
    // Teclado: o 1º Tab é o botão do menu; mais quatro (Início, Lançamentos, Calendário) chegam a "Contas"; Enter navega.
    for (let i = 0; i < 5; i++) await key('Tab')
    await key('Return')
    await shot(`${tag}-teclado-contas`)
    for (const [label, name] of [
      ['Lançamentos', 'lancamentos'],
      ['Contas', 'contas'],
      ['Configurações', 'configuracoes']
    ]) {
      await navTo(label)
      await shot(`${tag}-${name}`)
    }
    // Menu: fechando (meio da transição), fechado, foco com dica, e abrindo de novo.
    await navTo('Início')
    await wait(600)
    await toggle()
    await shot(`${tag}-menu-fechando-1`, 60)
    await shot(`${tag}-menu-fechando-2`, 60)
    await shot(`${tag}-menu-fechado`)
    await load('t=' + Date.now(), 'closed')
    await toggle()
    await shot(`${tag}-menu-abrindo-1`, 60)
    await shot(`${tag}-menu-abrindo-2`, 60)
    await load('vitrine', 'closed')
    await shot(`${tag}-vitrine-menu-fechado`)
    await load('vitrine')
    await shot(`${tag}-vitrine`)
    await click('[data-shot="drawer"]')
    await shot(`${tag}-drawer`)
    await key('Escape')
    await wait(400)
    await click('[data-shot="modal"]')
    await shot(`${tag}-modal`)
    await key('Escape')
    await wait(400)
    await click('[data-shot="toast"]')
    await shot(`${tag}-toast`)
    // Movimento reduzido: a largura troca na hora, só os rótulos esmaecem.
    await click('[data-shot="reduzir"]')
    await toggle()
    await shot(`${tag}-reduzido-fechando`, 40)
    await shot(`${tag}-reduzido-fechado`)
    await toggle()
    await shot(`${tag}-reduzido-abrindo`, 40)
  }
  app.quit()
}
