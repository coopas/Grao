import { closeSync, existsSync, fsyncSync, openSync, readdirSync, realpathSync, renameSync, rmSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { randomBytes } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'

// Peças comuns de backup, importação e recuperação: nomes, temporários e trocas de arquivo.

/** Prefixo de todo arquivo temporário; o que sobrar de uma tentativa interrompida é apagado na abertura. */
export const TEMP_PREFIX = '.grao-temp-'

const pad = (n: number) => String(n).padStart(2, '0')

/** `AAAAMMDD-HHMMSS` na hora local. */
export function stamp(now: Date): string {
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
}

/** Arquivos que o SQLite mantém ao lado do banco. */
export const sideFiles = (path: string) => [`${path}-wal`, `${path}-shm`, `${path}-journal`]

/** Caminho temporário na mesma pasta do alvo (a renomeação final fica no mesmo disco). */
export function tempBeside(target: string, now: Date): string {
  return join(dirname(target), `${TEMP_PREFIX}${stamp(now)}-${randomBytes(3).toString('hex')}.db`)
}

/** Apaga um arquivo e seus anexos do SQLite, sem reclamar se não existirem. */
export function removeWithSideFiles(path: string): void {
  for (const p of [path, ...sideFiles(path)]) rmSync(p, { force: true })
}

/** Apaga os temporários deixados por uma tentativa interrompida. */
export function cleanTemp(dir: string): void {
  if (!existsSync(dir)) return
  for (const name of readdirSync(dir)) {
    if (name.startsWith(TEMP_PREFIX)) rmSync(join(dir, name), { force: true, recursive: true })
  }
}

/**
 * Primeiro nome livre: `base.db`, `base-2.db`, `base-3.db`... Livre quer dizer sem o arquivo e sem
 * nenhum anexo (`-wal`, `-shm`, `-journal`): um anexo guardado sozinho com o mesmo nome não pode ser
 * sobrescrito por outro guardado depois.
 */
export function freePath(dir: string, base: string, ext = '.db'): string {
  const taken = (p: string) => [p, ...sideFiles(p)].some((f) => existsSync(f))
  let path = join(dir, `${base}${ext}`)
  for (let n = 2; taken(path); n++) path = join(dir, `${base}-${n}${ext}`)
  return path
}

const canonical = (p: string): string => {
  let full = resolve(p)
  try {
    full = realpathSync.native(full)
  } catch {
    // Não existe (um destino a criar): resolve a pasta, que costuma existir.
    try {
      full = join(realpathSync.native(dirname(full)), basename(full))
    } catch {
      // nem a pasta: fica o caminho resolvido
    }
  }
  return process.platform === 'win32' || process.platform === 'darwin' ? full.toLowerCase() : full
}

/** Os dois caminhos apontam para o mesmo arquivo (ignora maiúsculas no Windows e no macOS). */
export function samePath(a: string, b: string): boolean {
  return canonical(a) === canonical(b)
}

/** O caminho é o banco vivo ou um dos seus anexos (-wal, -shm, -journal). */
export function touchesLive(path: string, livePath: string): boolean {
  return [livePath, ...sideFiles(livePath)].some((p) => samePath(path, p))
}

/** O caminho fica dentro de `dir` (ou é a própria pasta). */
export function isInside(path: string, dir: string): boolean {
  const rel = relative(canonical(dir), canonical(path))
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

/**
 * URI `file:` para o SQLite. Caminho de rede (`\\servidor\pasta\arquivo`) vira `file:////servidor/...`:
 * o SQLite recusa URI com servidor (`file://servidor/...`), e `pathToFileURL` ainda descarta
 * `localhost`. Com quatro barras o servidor fica no caminho e o Windows abre como UNC.
 * (`\\?\` e `\\.\` ficam de fora: seguem pelo caminho comum.)
 */
export function readOnlyUrl(path: string): URL {
  let url: URL
  if (/^[\\/]{2}[^\\/?.]/.test(path)) {
    const parts = path.slice(2).split(/[\\/]+/).filter(Boolean)
    url = new URL(`file:////${parts.map(encodeURIComponent).join('/')}`)
  } else {
    url = pathToFileURL(resolve(path))
  }
  url.searchParams.set('immutable', '1')
  return url
}

/**
 * Abre um arquivo de outra origem só para leitura e sem trava (`immutable`): o SQLite não cria
 * `-wal` nem `-shm` ao lado e não escreve nada, mesmo se o arquivo estiver em modo WAL.
 */
export function openReadOnly(path: string): DatabaseSync {
  return new DatabaseSync(readOnlyUrl(path), { readOnly: true })
}

/**
 * Grava `dest` por um temporário na mesma pasta, renomeado no fim: nunca fica um arquivo pela
 * metade com o nome final. `write` recebe o caminho do temporário. Falha se `dest` já existe.
 */
export function writeVia(dest: string, now: Date, write: (temp: string) => void): void {
  if (existsSync(dest)) throw new Error(`O destino já existe: ${basename(dest)}`)
  const temp = tempBeside(dest, now)
  try {
    write(temp)
    syncFile(temp)
    if (existsSync(dest)) throw new Error(`O destino já existe: ${basename(dest)}`)
    renameRetrying(temp, dest)
  } catch (e) {
    removeWithSideFiles(temp)
    throw e
  }
  syncDir(dirname(dest))
}

/**
 * Manda para o disco o que está no cache do sistema (`fsync`; `FlushFileBuffers` no Windows). O SQLite não
 * faz isso no arquivo que o `VACUUM INTO` gera: sem isto, uma queda de energia logo depois da renomeação
 * poderia deixar com o nome final um arquivo pela metade.
 */
export function syncFile(path: string): void {
  const fd = openSync(path, 'r+')
  try {
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

/** Grava no disco a entrada da pasta (a renomeação), onde o sistema deixa abrir a pasta para isso (no Windows, não). */
export function syncDir(dir: string): void {
  let fd: number | null = null
  try {
    fd = openSync(dir, 'r')
    fsyncSync(fd)
  } catch {
    // Windows (EISDIR/EPERM): a pasta não abre como arquivo; fica a renomeação que o sistema já fez
  } finally {
    if (fd !== null) closeSync(fd)
  }
}

const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

/** No Windows um antivírus ou o indexador às vezes segura o arquivo por um instante: tenta de novo. */
export function renameRetrying(from: string, to: string): void {
  for (let attempt = 0; ; attempt++) {
    try {
      renameSync(from, to)
      return
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code
      if (attempt >= 4 || (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES')) throw e
      sleep(100)
    }
  }
}
