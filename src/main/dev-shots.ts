import { app, type BrowserWindow } from 'electron'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// Capturas da janela para comparar com as referências. Só em desenvolvimento e só
// com GRAO_SHOTS=<pasta> no ambiente:  GRAO_SHOTS=./shots npm run dev
// Grava PNGs nos tamanhos 1280×820 e 1040×680 e fecha o app no fim.

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

export function shotsDir(): string | null {
  const dir = process.env['GRAO_SHOTS']
  return dir && !app.isPackaged ? dir : null
}

export async function runShots(win: BrowserWindow, dir: string): Promise<void> {
  mkdirSync(dir, { recursive: true })
  const js = (code: string) => win.webContents.executeJavaScript(code, true)
  const click = (selector: string) => js(`document.querySelector(${JSON.stringify(selector)})?.click()`)
  const key = async (keyCode: string) => {
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode })
    if (keyCode === 'Return') win.webContents.sendInputEvent({ type: 'char', keyCode: '\r' })
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode })
  }
  const shot = async (name: string, settle = 900) => {
    await wait(settle)
    const image = await win.webContents.capturePage()
    writeFileSync(join(dir, `${name}.png`), image.toPNG())
  }
  const navTo = (label: string) => click(`nav[aria-label="Menu"] button[aria-label="${label}"]`)

  const base = win.webContents.getURL().split(/[?#]/)[0]
  const toggle = () => click('nav[aria-label="Menu"] button[aria-expanded]')
  const load = async (query: string, sidebar: 'open' | 'closed' = 'open') => {
    await js(`localStorage.setItem('grao.sidebar', '${sidebar}')`)
    await win.loadURL(`${base}?${query}`)
    await wait(1200)
  }

  for (const [w, h] of [
    [1280, 820],
    [1040, 680]
  ]) {
    win.setSize(w, h)
    const tag = `${w}x${h}`
    await load('t=' + Date.now())
    await shot(`${tag}-inicio`)
    // Teclado: o 1º Tab é o botão do menu; mais três chegam a "Contas"; Enter navega.
    for (let i = 0; i < 4; i++) await key('Tab')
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
    await shot(`${tag}-menu-fechando`, 90)
    await shot(`${tag}-menu-fechado`)
    await load('t=' + Date.now(), 'closed')
    for (let i = 0; i < 3; i++) await key('Tab')
    await shot(`${tag}-menu-fechado-dica`)
    await toggle()
    await shot(`${tag}-menu-abrindo`, 140)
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
  }
  app.quit()
}
