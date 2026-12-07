import { app, type BrowserWindow } from 'electron'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// Roteiro de capturas da tela Configurações (só em desenvolvimento, com GRAO_SHOTS e
// GRAO_SHOTS_FLOW=configuracoes). Faz tudo pela própria interface, então usa o banco de
// GRAO_USER_DATA: aponte para uma pasta vazia. Cenário: cria "Padaria" dentro de "Mercado", lança
// nela, exclui "Padaria" movendo para "Mercado" e confere em Lançamentos.

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const SIZES: [number, number][] = [
  [1280, 820],
  [1040, 680]
]

function within<T>(promise: Promise<T>, ms = 5000): Promise<T | undefined> {
  return Promise.race([promise.catch(() => undefined), wait(ms).then(() => undefined)])
}

export async function runConfiguracoesShots(win: BrowserWindow, dir: string): Promise<void> {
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
      await shot(`t12-${name}-${w}x${h}`, settle)
    }
    win.setSize(SIZES[0][0], SIZES[0][1])
  }
  const dialog = '[role="dialog"][aria-labelledby]'

  await js(`localStorage.setItem('grao.sidebar', 'open')`)
  await wait(500)
  win.setSize(SIZES[0][0], SIZES[0][1])

  // Uma conta para lançar.
  await clickLabel('Contas')
  await wait(800)
  await clickText('button', 'Nova conta')
  await wait(600)
  await fill('input[type="text"]:not([inputmode])', 'Nubank')
  await clickText('[role="radio"]', 'Conta corrente')
  await fill('input[inputmode="decimal"]', '1.000,00')
  await wait(200)
  await clickText('button[type="submit"]', 'Criar conta')
  await wait(1200)

  await clickLabel('Configurações')
  await wait(900)
  await bothSizes('categorias')

  // Criar "Padaria" dentro de "Mercado".
  await clickLabel('Nova subcategoria de Mercado')
  await wait(600)
  await fill(`${dialog} input[type="text"]`, 'Padaria')
  await bothSizes('nova-subcategoria', 500)
  await clickText(`${dialog} button[type="submit"]`, 'Criar')
  await wait(1200)
  await bothSizes('categorias-com-padaria')

  // Trocar a arte.
  await clickLabel('Trocar a arte de Restaurante')
  await wait(700)
  await js(`document.querySelector('${dialog} [role="radio"][aria-label="Delivery"]')?.click()`)
  await bothSizes('arte', 500)
  key('Escape')
  await wait(500)

  // Lançar em "Padaria".
  key('N', ['control'])
  await wait(700)
  await fill(`${dialog} input[inputmode="decimal"]`, '12,50')
  await fill(`${dialog} input[placeholder^="Ex.:"]:not([maxlength])`, 'Pão francês')
  await js(`document.querySelectorAll('${dialog} button[aria-haspopup="listbox"]')[0]?.click()`)
  await wait(250)
  await clickText(`${dialog} [role="option"]`, 'Nubank')
  await wait(150)
  await js(`document.querySelectorAll('${dialog} button[aria-haspopup="listbox"]')[1]?.click()`)
  await wait(250)
  await clickText(`${dialog} [role="option"]`, 'Padaria')
  await wait(150)
  await clickText(`${dialog} button[type="submit"]`, 'Lançar')
  await wait(1200)

  // Excluir "Padaria" movendo para "Mercado".
  await clickLabel('Configurações')
  await wait(900)
  await clickLabel('Excluir Padaria')
  await wait(900)
  await bothSizes('excluir-antes', 400)
  await js(`document.querySelector('${dialog} button[aria-haspopup="listbox"]')?.click()`)
  await bothSizes('excluir-lista', 400)
  await clickText(`${dialog} [role="option"]`, 'Mercado')
  await bothSizes('excluir-depois', 500)
  await clickText(`${dialog} button`, 'Mover e excluir')
  await wait(1200)
  await bothSizes('categorias-sem-padaria')

  // Conferir em Lançamentos.
  await clickLabel('Lançamentos')
  await wait(1200)
  await bothSizes('lancamento-em-mercado')

  // Preferências.
  await clickLabel('Configurações')
  await wait(900)
  await clickText('[role="radio"]', 'Preferências')
  await bothSizes('preferencias', 700)
  await js(`document.querySelector('[role="switch"]')?.click()`)
  await bothSizes('preferencias-reduzido', 700)
  await clickText('[role="radio"]', 'Backup')
  await bothSizes('backup', 700)
  app.quit()
}
