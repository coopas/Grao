// Roteiro da fumaça (só em build de depuração). O Rust o injeta a cada carga de página, com
// window.__GRAO_SMOKE_STAGE__ = número da carga, e espera `smoke_done` com o resultado.
// Os "ms" de cada passo contam do início da navegação (performance.now()).
;(async () => {
  if (window.__GRAO_SMOKE_RUNNING__) return
  window.__GRAO_SMOKE_RUNNING__ = true

  const GENERIC = 'Algo deu errado. Nada foi alterado.'
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const steps = []
  const step = (name, detail) => steps.push(detail === undefined ? { name, ms: Math.round(performance.now()) } : { name, ms: Math.round(performance.now()), detail })
  const result = { ok: false, stage: window.__GRAO_SMOKE_STAGE__, steps }
  const rejection = (promise) => promise.then(() => null, (error) => error)

  try {
    step('roteiro', { bridge: typeof window.grao === 'object' })

    // A página carregou e o React montou alguma coisa (a espera em si prova que os timers andam).
    const deadline = Date.now() + 20000
    while (!document.getElementById('root')?.children.length) {
      if (Date.now() > deadline) throw new Error('#root sem filhos em 20 s')
      await sleep(25)
    }
    step('root', { bridge: typeof window.grao === 'object' })

    // Informativos: a janela escondida não reprova por eles.
    result.visibilityState = document.visibilityState
    result.animationFrame = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), 2000)
      requestAnimationFrame(() => {
        clearTimeout(timer)
        resolve(true)
      })
    })
    step('animationFrame', result.animationFrame)

    // O banco abriu na pasta descartável (sem recuperação).
    const status = await window.grao.recovery.status()
    if (status !== null) throw new Error(`recovery.status devolveu ${JSON.stringify(status)}`)
    step('recovery.status')

    // Um canal de dados responde do banco de verdade (pasta vazia: nenhuma conta).
    const accounts = await window.grao.accounts.list()
    if (!Array.isArray(accounts) || accounts.length !== 0) throw new Error(`accounts.list devolveu ${JSON.stringify(accounts)}`)
    step('accounts.list')

    // A barra de título é da casca: estado válido resolve null; inválido rejeita com a frase da guarda.
    const bar = await window.grao.window.titleBar('normal')
    if (bar !== null) throw new Error(`window.titleBar devolveu ${JSON.stringify(bar)}`)
    const refused = await rejection(window.grao.window.titleBar('roxo'))
    if (!(refused instanceof Error) || refused.message !== 'Dados inválidos: faixa da janela.') {
      throw new Error(`window.titleBar('roxo') devia rejeitar com a frase da guarda; veio ${String(refused)}`)
    }
    step('window.titleBar')

    // Argumento que o Rust não lê (metade de um par substituto): a frase genérica, nunca o texto do serde.
    const unreadable = await rejection(window.__TAURI_INTERNALS__.invoke('grao_call', { channel: 'grao:accounts.list', args: '["\\ud800"]' }))
    if (unreadable !== GENERIC) throw new Error(`argumento ilegível devia rejeitar com a frase genérica; veio ${String(unreadable)}`)
    step('argumento ilegível')

    // A faixa do topo no Windows: 31 px da barra nativa + 5 px da página.
    const band = document.documentElement.style.getPropertyValue('--titlebar-h')
    if (navigator.userAgent.includes('Windows') && band !== '5px') throw new Error(`--titlebar-h = ${JSON.stringify(band)}`)
    step('faixa do topo', band)

    result.ok = true
  } catch (error) {
    result.error = error instanceof Error ? error.message : String(error)
  }
  await window.__TAURI_INTERNALS__.invoke('smoke_done', { result })
})()
