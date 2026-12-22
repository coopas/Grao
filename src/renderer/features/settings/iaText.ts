/**
 * O comando que registra o Grão no Claude Code. `mcp` sem traços: num `--mcp` o Claude leria uma opção dele, e o `--`
 * que evitaria isso some no PowerShell.
 */
export function claudeCodeCommand(exe: string): string {
  return `claude mcp add --scope user grao "${exe}" mcp`
}

/** O trecho do `claude_desktop_config.json`. */
export function claudeDesktopConfig(exe: string): string {
  return JSON.stringify({ mcpServers: { grao: { command: exe, args: ['--mcp'] } } }, null, 2)
}

/** `at`: segundos unix, ou nulo se nunca houve. */
export function lastAccessText(at: number | null): string {
  if (at === null) return 'Nenhuma IA usou o Grão ainda.'
  const when = new Date(at * 1000)
  const day = when.toLocaleDateString('pt-BR')
  const time = when.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
  return `Último acesso de uma IA: ${day}, ${time}.`
}
