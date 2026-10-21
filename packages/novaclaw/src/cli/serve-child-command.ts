export * as ServeChildCommand from "./serve-child-command"

import path from "node:path"

export interface ProcessArguments {
  readonly execPath: string
  readonly execArgv: readonly string[]
  readonly argv: readonly string[]
}

export function make(input: ProcessArguments): string[] {
  const rest = input.argv.slice(1)
  const compiledEntry = rest[0]?.replaceAll("\\", "/")
  const virtualEntry = compiledEntry?.toLowerCase()
  const compiled =
    compiledEntry !== undefined &&
    (virtualEntry?.includes("/~bun/root/") === true ||
      virtualEntry?.includes("/$bunfs/root/") === true ||
      path.resolve(compiledEntry) === path.resolve(input.execPath))
  if (compiled) rest.shift()

  const runtime: string[] = []
  for (let i = 0; !compiled && i < input.execArgv.length; i++) {
    const arg = input.execArgv[i]!
    if (arg === "--") continue
    if (arg === "--cwd") {
      i++
      continue
    }
    if (arg.startsWith("--cwd=")) continue
    runtime.push(arg)
  }

  return [input.execPath, ...runtime, ...rest, "--no-supervise"]
}

export const current = (): string[] =>
  make({ execPath: process.execPath, execArgv: process.execArgv, argv: process.argv })
