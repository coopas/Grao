// Roteiro da fumaça (só em build de depuração). O Rust o injeta a cada carga de página, com
// window.__GRAO_SMOKE_STAGE__ = número da carga, e espera `smoke_done` com o resultado.
// Os "ms" de cada passo contam do início da navegação (performance.now()).
;(async () => {
  if (window.__GRAO_SMOKE_RUNNING__) return
  window.__GRAO_SMOKE_RUNNING__ = true

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const steps = []
  const step = (name, detail) => steps.push(detail === undefined ? { name, ms: Math.round(performance.now()) } : { name, ms: Math.round(performance.now()), detail })
  const result = { ok: false, stage: window.__GRAO_SMOKE_STAGE__, steps }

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

    const status = await window.grao.recovery.status()
    if (status !== null) throw new Error(`recovery.status devolveu ${JSON.stringify(status)}`)
    step('recovery.status')

    let rejection
    try {
      await window.grao.accounts.list()
    } catch (error) {
      rejection = error
    }
    if (!(rejection instanceof Error) || rejection.message !== 'backend falso') {
      throw new Error(`accounts.list devia rejeitar com Error('backend falso'); veio ${String(rejection)}`)
    }
    step('accounts.list rejeita')

    result.ok = true
  } catch (error) {
    result.error = error instanceof Error ? error.message : String(error)
  }
  await window.__TAURI_INTERNALS__.invoke('smoke_done', { result })
})()
