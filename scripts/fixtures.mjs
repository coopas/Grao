// Gera as fixtures de conformidade (conformance/) a partir do TypeScript de hoje.
//   node scripts/fixtures.mjs          apaga o que foi gerado, grava de novo e confere a cobertura
//   node scripts/fixtures.mjs --check  o mesmo e depois `git diff --exit-code -- conformance` (determinismo)
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

const root = join(import.meta.dirname, '..')
const out = join(root, 'conformance')
const parts = join(root, 'node_modules', '.grao-fixtures')

// Tudo o que foi gerado sai antes (um roteiro renomeado não pode ficar para trás); o retrato do esquema e o README
// são escritos à mão, e `files/rust` é o backup exportado pelo Rust (não sai deste gerador).
const KEPT = ['schema.snapshot.txt', 'README.md']
const KEPT_IN_FILES = ['rust']
rmSync(parts, { recursive: true, force: true })
if (existsSync(out)) {
  for (const name of readdirSync(out)) {
    if (KEPT.includes(name)) continue
    if (name === 'files') {
      for (const inner of readdirSync(join(out, name)))
        if (!KEPT_IN_FILES.includes(inner)) rmSync(join(out, name, inner), { recursive: true, force: true })
      continue
    }
    rmSync(join(out, name), { recursive: true, force: true })
  }
}

const vitest = join(root, 'node_modules', 'vitest', 'vitest.mjs')
const env = { ...process.env, GRAO_FIXTURES: '1' }
const run = (args, extra = {}) => {
  const r = spawnSync(process.execPath, [vitest, 'run', ...args], { cwd: root, env: { ...env, ...extra }, stdio: 'inherit' })
  if (r.status !== 0) process.exit(r.status ?? 1)
}
run(['--project', 'record'])
// Os fluxos de backup copiam os arquivos nomeados que a primeira passada gravou.
run(['--project', 'record'], { GRAO_FIXTURES_STAGE: 'flows' })
// A conferência de cobertura junta os pedaços (e grava files/manifest.json) antes do replay, que lê o manifesto.
run(['--project', 'record-coverage', 'tests/conformance/coverage.gen.test.ts'])
run(['--project', 'record-coverage', 'tests/conformance/replay.gen.test.ts'])

if (process.argv.includes('--check')) {
  const diff = spawnSync('git', ['diff', '--exit-code', '--stat', '--', 'conformance'], { cwd: root, stdio: 'inherit' })
  // Arquivo novo ou apagado também é diferença (o `git diff` sozinho não vê os que não estão versionados).
  const status = spawnSync('git', ['status', '--porcelain', '--', 'conformance'], { cwd: root, encoding: 'utf8' })
  if (status.stdout.trim()) console.error(status.stdout)
  if (diff.status !== 0 || status.stdout.trim()) {
    console.error('fixtures:check: as fixtures geradas agora diferem das versionadas.')
    process.exit(1)
  }
  console.log('fixtures:check: nenhuma diferença.')
}
