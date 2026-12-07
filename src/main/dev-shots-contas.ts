import { app, type BrowserWindow } from 'electron'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// Roteiro de capturas da tela Contas (só em desenvolvimento, com GRAO_SHOTS e
// GRAO_SHOTS_FLOW=contas). Cria as contas pela própria interface, então usa o banco
// de GRAO_USER_DATA: aponte para uma pasta vazia. Com GRAO_SHOTS_FLOW=contas-depois
// só captura o que já está gravado (confere a persistência após reiniciar).

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const SIZES: [number, number][] = [
  [1280, 820],
  [1040, 680]
]

function within<T>(promise: Promise<T>, ms = 5000): Promise<T | undefined> {
  return Promise.race([promise.catch(() => undefined), wait(ms).then(() => undefined)])
}

export async function runContasShots(win: BrowserWindow, dir: string, flow: string): Promise<void> {
  mkdirSync(dir, { recursive: true })
  win.webContents.setBackgroundThrottling(false)
  win.setAlwaysOnTop(true)
  win.focus()
  const js = (code: string) => within(win.webContents.executeJavaScript(code, true))
  const clickText = (selector: string, text: string) =>
    js(`[...document.querySelectorAll(${JSON.stringify(selector)})].find(e => e.textContent.includes(${JSON.stringify(text)}))?.click()`)
  const clickLabel = (label: string) => js(`document.querySelector('[aria-label=${JSON.stringify(label)}]')?.click()`)
  const fill = (selector: string, value: string) =>
    js(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)})
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(value)})
      el.dispatchEvent(new Event('input', { bubbles: true }))
    })()`)
  const key = (keyCode: string) => {
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode })
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode })
  }
  const shot = async (name: string, settle = 900) => {
    await wait(settle)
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
      await shot(`t9-${name}-${w}x${h}`, settle)
    }
  }
  const create = async (name: string, type: string, money: string) => {
    await clickText('button', 'Nova conta')
    await wait(600)
    await fill('input[type="text"]:not([inputmode])', name)
    await clickText('[role="radio"]', type)
    if (money) await fill('input[inputmode="decimal"]', money)
    await wait(200)
    await clickText('button[type="submit"]', 'Criar conta')
    await wait(1200)
  }

  await js(`localStorage.setItem('grao.sidebar', 'open')`)
  await wait(500)
  await clickLabel('Contas')
  await wait(800)

  if (flow === 'contas-depois') {
    await bothSizes('depois-de-reiniciar')
    app.quit()
    return
  }

  await bothSizes('vazio')
  win.setSize(SIZES[0][0], SIZES[0][1])
  await create('Nubank', 'Conta corrente', '1.000,00')
  await create('Carteira', 'Dinheiro', '50,00')
  await bothSizes('duas-contas', 1400)
  await clickText('button', 'Nova conta')
  await wait(600)
  await fill('input[type="text"]:not([inputmode])', 'Reserva')
  await clickText('[role="radio"]', 'Poupança')
  await fill('input[inputmode="decimal"]', '25.000,00')
  await bothSizes('gaveta', 700)
  key('Escape')
  await wait(600)
  await clickLabel('Arquivar Carteira')
  await bothSizes('confirmar-arquivar', 700)
  await clickText('[role="dialog"] button', 'Arquivar')
  await wait(900)
  await clickText('button', 'Arquivadas')
  await bothSizes('arquivada', 900)
  app.quit()
}
