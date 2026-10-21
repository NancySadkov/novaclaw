export function terminalTargetLine(input: {
  server: string
  shell?: string
  cwd?: string
}): string {
  return [input.server, input.cwd, shellName(input.shell)].filter((part): part is string => !!part).join(" · ")
}

export function shellName(command?: string): string | undefined {
  if (!command) return undefined
  const base = command.split(/[\\/]/).pop()
  if (!base) return undefined
  const trimmed = base.replace(/\.exe$/i, "")
  return trimmed || undefined
}
