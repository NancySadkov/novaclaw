export * as Scratch from "./scratch"

import fsp from "node:fs/promises"
import path from "node:path"
import { Global } from "./global"

export function root(): string {
  return process.env.NOVACLAW_SCRATCH_ROOT ?? path.join(Global.Path.data, "scratch")
}

export async function ensure(): Promise<string> {
  const base = root()
  await fsp.mkdir(base, { recursive: true })
  return base
}

export function forAgent(agentID: string): string {
  return path.join(root(), agentID)
}

export async function ensureForAgent(agentID: string, _displayName?: string): Promise<string> {
  const dir = forAgent(agentID)
  await fsp.mkdir(dir, { recursive: true })
  return dir
}

export function contains(target: string): boolean {
  const base = path.resolve(root())
  const resolved = path.resolve(target)
  return resolved === base || resolved.startsWith(base + path.sep)
}
