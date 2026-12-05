export * as Scratch from "./scratch"

import { Directory } from "./util/directory"
import fs from "node:fs"
import path from "node:path"
import { Global } from "./global"

export function root(): string {
  return process.env.NOVACLAW_SCRATCH_ROOT ?? path.join(Global.Path.data, "scratch")
}

export async function ensure(): Promise<string> {
  const base = root()
  await Directory.ensure(base)
  return base
}

export const SAVED_FOLDER = "saved"

export function forAgent(agentID: string): string {
  return path.join(root(), agentID)
}

export async function ensureForAgent(agentID: string): Promise<string> {
  const dir = forAgent(agentID)
  await Directory.ensure(path.join(dir, SAVED_FOLDER))
  return dir
}

export function contains(target: string): boolean {
  const base = path.resolve(root())
  const resolved = path.resolve(target)
  return resolved === base || resolved.startsWith(base + path.sep)
}

const realOf = (target: string): string | undefined => {
  try {
    return fs.realpathSync.native(target)
  } catch {
    return undefined
  }
}

const comparable = (target: string) => {
  const resolved = path.resolve(target)
  return process.platform === "win32" ? resolved.toLowerCase() : resolved
}

const isLink = (target: string): boolean => {
  try {
    return fs.lstatSync(target).isSymbolicLink()
  } catch {
    return false
  }
}

const removeLink = (target: string) => {
  try {
    fs.unlinkSync(target)
  } catch {
    fs.rmdirSync(target)
  }
}

export const sameFolder = (left: string, right: string): boolean => {
  const a = realOf(left)
  const b = realOf(right)
  return a !== undefined && b !== undefined ? comparable(a) === comparable(b) : comparable(left) === comparable(right)
}

export type Restoration =
  | { readonly kind: "unchanged" }
  | { readonly kind: "restored"; readonly from: string; readonly to: string }
  | { readonly kind: "held"; readonly from: string; readonly to: string; readonly error: unknown }

const linksTo = (real: string): string[] => {
  let entries: string[] = []
  try {
    entries = fs.readdirSync(root())
  } catch {
    return []
  }
  return entries
    .map((entry) => path.join(root(), entry))
    .filter((candidate) => isLink(candidate) && realOf(candidate) !== undefined && comparable(realOf(candidate)!) === comparable(real))
}

export function restore(agentID: string): Restoration {
  const home = forAgent(agentID)
  if (!isLink(home)) return { kind: "unchanged" }
  const real = realOf(home)
  if (real === undefined) {
    removeLink(home)
    return { kind: "unchanged" }
  }
  if (comparable(path.dirname(real)) !== comparable(realOf(root()) ?? root())) return { kind: "unchanged" }
  const aliases = linksTo(real)
  removeLink(home)
  try {
    fs.renameSync(real, home)
  } catch (error) {
    fs.symlinkSync(real, home, process.platform === "win32" ? "junction" : "dir")
    return { kind: "held", from: real, to: home, error }
  }
  for (const alias of aliases) if (comparable(alias) !== comparable(home)) removeLink(alias)
  return { kind: "restored", from: real, to: home }
}
