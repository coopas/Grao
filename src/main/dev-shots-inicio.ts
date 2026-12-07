import { app, type BrowserWindow } from 'electron'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// Roteiro de capturas da tela Início (só em desenvolvimento, com GRAO_SHOTS e
// GRAO_SHOTS_FLOW=inicio*). Usa o banco de GRAO_USER_DATA; nunca os dados reais.
//   inicio-vazio: pasta vazia. Sem conta (convite), cria uma conta pela tela Contas e
//                 captura o período vazio.
//   inicio-misto: banco semeado com `--misto` (patrimônio negativo que vira positivo):
//                 Mês e o hover na área.
//   inicio:       banco semeado por `scripts/semear-lancamentos.mjs <pasta> --realista`.
//                 Mês, Semana e Dia, o meio da troca, hover e foco numa barra, o fim da
//                 página, o clique na barra, e confere os totais com a lista de Lançamentos.

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const SIZES: [number, number][] = [
  [1280, 820],
  [1040, 680]
]

function within<T>(promise: Promise<T>, ms = 5000): Promise<T | undefined> {
  return Promise.race([promise.catch(() => undefined), wait(ms).then(() => undefined)])
}

export async function runInicioShots(win: BrowserWindow, dir: string, flow: string): Promise<void> {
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
  const size = (w: number, h: number) => {
    if (win.isMaximized()) win.unmaximize()
    win.setSize(w, h)
  }
  const bothSizes = async (name: string, settle = 900, before?: () => Promise<unknown>) => {
    for (const [w, h] of SIZES) {
      size(w, h)
      await wait(300)
      await before?.()
      await shot(`t11-${name}-${w}x${h}`, settle)
    }
    size(SIZES[0][0], SIZES[0][1])
  }
  const scrollTo = (where: 'top' | 'bottom') =>
    js(`(() => {
      const s = [...document.querySelectorAll('main *')].find(e => getComputedStyle(e).overflowY === 'auto')
      if (s) s.scrollTop = ${where === 'top' ? 0 : 's.scrollHeight'}
    })()`)
  const period = (label: string) => clickText('[role="radiogroup"] [role="radio"]', label)
  const cards = () =>
    js<Record<string, string>>(`Object.fromEntries([...document.querySelectorAll('main section h2')].map(h => [h.textContent, h.closest('section').querySelector('.visually-hidden')?.textContent ?? '']).filter(([, v]) => v))`)
  const bar = (index: number) =>
    js<{ x: number; y: number } | null>(`(() => {
      const b = document.querySelectorAll('main button[data-bar]')[${index}]
      if (!b) return null
      b.scrollIntoView({ block: 'center' })
      const r = b.getBoundingClientRect()
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height * 0.45) }
    })()`)

  // Cursor real sobre a área do patrimônio, a 40% da largura.
  const areaHover = async () => {
    const p = await js<{ x: number; y: number } | null>(`(() => {
      const a = document.querySelector('main [aria-label^="Patrimônio"][tabindex]')
      if (!a) return null
      a.scrollIntoView({ block: 'center' })
      const r = a.getBoundingClientRect()
      return { x: Math.round(r.left + r.width * 0.4), y: Math.round(r.top + r.height * 0.5) }
    })()`)
    if (p) win.webContents.sendInputEvent({ type: 'mouseMove', x: p.x, y: p.y })
  }

  await js(`localStorage.setItem('grao.sidebar', 'open')`)
  await wait(1200)

  if (flow === 'inicio-misto') {
    await bothSizes('misto', 1400)
    await bothSizes('misto-hover-area', 500, areaHover)
    app.quit()
    return
  }

  if (flow === 'inicio-vazio') {
    await bothSizes('sem-contas', 1000)
    await clickText('main button', 'Criar a primeira conta')
    await wait(900)
    const dialog = '[role="dialog"][aria-labelledby]'
    await clickText('main button', 'Nova conta')
    await wait(700)
    await fill(`${dialog} input[type="text"]:not([inputmode])`, 'Nubank')
    await clickText(`${dialog} [role="radio"]`, 'Conta corrente')
    await fill(`${dialog} input[inputmode="decimal"]`, '1.000,00')
    await wait(200)
    await clickText(`${dialog} button[type="submit"]`, 'Criar conta')
    await wait(1200)
    await clickLabel('Início')
    await wait(1000)
    await bothSizes('periodo-vazio', 1200)
    console.log('capturas: período vazio', JSON.stringify(await cards()))
    app.quit()
    return
  }

  // Com dados: a entrada na tela (gráficos crescendo), Mês (o padrão), Semana com o meio
  // da troca, depois Dia.
  size(1280, 820)
  await clickLabel('Contas')
  await wait(900)
  await clickLabel('Início')
  await shot('t11-entrada-1280x820', 420)
  await bothSizes('mes', 1400)
  console.log('capturas: mês', JSON.stringify(await cards()))
  await bothSizes('mes-fim', 600, () => scrollTo('bottom'))
  await scrollTo('top')

  size(1280, 820)
  await wait(400)
  await period('Semana')
  await shot('t11-transicao-1-1280x820', 70)
  await shot('t11-transicao-2-1280x820', 90)
  await bothSizes('semana', 1200)
  console.log('capturas: semana', JSON.stringify(await cards()))
  await period('Dia')
  await bothSizes('dia', 1200)
  console.log('capturas: dia', JSON.stringify(await cards()))
  await period('Mês')
  await wait(1200)

  // Hover numa barra (o cursor de verdade) e foco pelo teclado noutra.
  await bothSizes('hover-barra', 500, async () => {
    const p = await bar(2)
    if (p) win.webContents.sendInputEvent({ type: 'mouseMove', x: p.x, y: p.y })
  })
  await bothSizes('hover-area', 500, areaHover)
  win.webContents.sendInputEvent({ type: 'mouseMove', x: 5, y: 5 })
  await bothSizes('foco-barra', 500, async () => {
    win.webContents.sendInputEvent({ type: 'mouseMove', x: 5, y: 5 })
    await bar(1)
    // Um Tab real antes do foco faz o navegador mostrar o anel de foco (:focus-visible).
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Tab' })
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Tab' })
    await js(`document.querySelectorAll('main button[data-bar]')[1]?.focus()`)
  })
  await scrollTo('top')

  // Totais de cada período contra a lista de Lançamentos (mês atual, só pagos).
  const listSums = await (async () => {
    await clickLabel('Lançamentos')
    await wait(1400)
    return js<{ receitas: number; despesas: number }>(`(() => {
      const cents = (t) => Number(t.replace(/[^0-9]/g, ''))
      let receitas = 0, despesas = 0
      for (const li of document.querySelectorAll('main li[data-kind]')) {
        if (li.dataset.pending) continue
        const amount = li.querySelector('[class*="amount"]')?.textContent ?? ''
        if (li.dataset.kind === 'receita') receitas += cents(amount)
        if (li.dataset.kind === 'despesa') despesas += cents(amount)
      }
      return { receitas, despesas }
    })()`)
  })()
  console.log('capturas: lista de lançamentos do mês (pagos)', JSON.stringify(listSums))
  await clickLabel('Início')
  await wait(1200)

  // Clique na maior barra: Lançamentos filtrado pela categoria.
  await bar(0)
  await js(`document.querySelectorAll('main button[data-bar]')[0]?.click()`)
  await wait(1200)
  await bothSizes('barra-lancamentos', 900)
  app.quit()
}
