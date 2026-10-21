export * as McpChildEnv from "./child-env"

export function childEnvironment(input: {
  readonly command: string
  readonly declared?: Readonly<Record<string, string>> | undefined
  readonly parent?: NodeJS.ProcessEnv
  readonly defaults: Readonly<Record<string, string>>
}): Record<string, string> {
  const parent = input.parent ?? process.env
  const env: Record<string, string> = { ...input.defaults }
  if (input.command === "novaclaw") {
    env.BUN_BE_BUN = "1"
    for (const [name, value] of Object.entries(parent)) {
      if (value === undefined) continue
      if (name.startsWith("NOVACLAW_") || name.startsWith("XDG_")) env[name] = value
    }
  }
  for (const [name, value] of Object.entries(input.declared ?? {})) env[name] = value
  return env
}
