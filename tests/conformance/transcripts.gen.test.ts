// Roteiros escritos à mão (a prova principal): só chamadas de canal a partir de um banco novo, relógio por
// passo, replay puro (sem `load`). Cada roteiro vira conformance/transcripts/<nome>.json.
import { expect, test, vi } from 'vitest'
import { endTranscript, startTranscript } from './record'
import { Scenario, type ScenarioRun } from './scenario'
import contasCategoriasEtiquetas from './scenarios/contas-categorias-etiquetas'
import lancamentos from './scenarios/lancamentos'
import cartaoComprasParcelas from './scenarios/cartao-compras-parcelas'
import faturasPagamentosEstornos from './scenarios/faturas-pagamentos-estornos'
import contasFixas from './scenarios/contas-fixas'
import geracaoERelogio from './scenarios/geracao-e-relogio'
import painelCalendarioAgenda from './scenarios/painel-calendario-agenda'
import guardas from './scenarios/guardas'
import ricoV2 from './scenarios/rico-v2'
import textosEPlanilha from './scenarios/textos-e-planilha'
import carimbosDeHora from './scenarios/carimbos-de-hora'
import lacunasLancamentos from './scenarios/lacunas-lancamentos'
import lacunasCanais from './scenarios/lacunas-canais'
import lacunasRecorrencias from './scenarios/lacunas-recorrencias'
import lacunasSaldoReal from './scenarios/lacunas-saldo-real'
import lacunasGeracaoNasLeituras from './scenarios/lacunas-geracao-nas-leituras'
import lacunasVisoes from './scenarios/lacunas-visoes'
import planilhaTabCr from './scenarios/planilha-tab-cr'
import lacunasReativarEFrases from './scenarios/lacunas-reativar-e-frases'

const SCENARIOS: [string, ScenarioRun][] = [
  ['contas-categorias-etiquetas', contasCategoriasEtiquetas],
  ['lancamentos', lancamentos],
  ['cartao-compras-parcelas', cartaoComprasParcelas],
  ['faturas-pagamentos-estornos', faturasPagamentosEstornos],
  ['contas-fixas', contasFixas],
  ['geracao-e-relogio', geracaoERelogio],
  ['painel-calendario-agenda', painelCalendarioAgenda],
  ['guardas', guardas],
  ['rico-v2', ricoV2],
  ['textos-e-planilha', textosEPlanilha],
  ['carimbos-de-hora', carimbosDeHora],
  ['lacunas-lancamentos', lacunasLancamentos],
  ['lacunas-canais', lacunasCanais],
  ['lacunas-recorrencias', lacunasRecorrencias],
  ['lacunas-saldo-real', lacunasSaldoReal],
  ['lacunas-geracao-nas-leituras', lacunasGeracaoNasLeituras],
  ['lacunas-visoes', lacunasVisoes],
  ['planilha-tab-cr', planilhaTabCr],
  ['lacunas-reativar-e-frases', lacunasReativarEFrases]
]

test.each(SCENARIOS)('%s', (name, run) => {
  // O log de erros inesperados (e o aviso de cursor quebrado) não interessa aqui: o envelope gravado diz tudo.
  const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
  startTranscript(name, 'roteiro', true)
  const s = new Scenario(name)
  try {
    run(s)
  } finally {
    s.close()
    quiet.mockRestore()
  }
  expect(endTranscript()).toBe(name)
})
