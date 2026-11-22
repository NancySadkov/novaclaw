export * as Scratch from "./scratch"

import fs from "node:fs"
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

const folders = new Map<string, string>()

export const SAVED_FOLDER = "saved"

export function forAgent(agentID: string): string {
  return path.join(root(), folders.get(agentID) ?? agentID)
}

export async function ensureForAgent(agentID: string, _displayName?: string): Promise<string> {
  const dir = forAgent(agentID)
  await fsp.mkdir(path.join(dir, SAVED_FOLDER), { recursive: true })
  const anchor = path.join(root(), agentID)
  if (anchor !== dir && !fs.existsSync(anchor)) tryLink(dir, anchor)
  return dir
}

export function contains(target: string): boolean {
  const base = path.resolve(root())
  const resolved = path.resolve(target)
  return resolved === base || resolved.startsWith(base + path.sep)
}

export const slugOf = (name: string): string =>
  name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "")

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

function tryLink(target: string, at: string): boolean {
  try {
    fs.symlinkSync(target, at, process.platform === "win32" ? "junction" : "dir")
    return true
  } catch {
    return false
  }
}

export const sameFolder = (left: string, right: string): boolean => {
  const a = realOf(left)
  const b = realOf(right)
  return a !== undefined && b !== undefined ? comparable(a) === comparable(b) : comparable(left) === comparable(right)
}

export function pathsFor(agentID: string): readonly string[] {
  const current = forAgent(agentID)
  const real = realOf(current)
  const paths = [current]
  if (real === undefined) return paths
  let entries: string[] = []
  try {
    entries = fs.readdirSync(root())
  } catch {
    return paths
  }
  for (const entry of entries) {
    const candidate = path.join(root(), entry)
    if (comparable(candidate) === comparable(current) || !isLink(candidate)) continue
    const resolved = realOf(candidate)
    if (resolved !== undefined && comparable(resolved) === comparable(real)) paths.push(candidate)
  }
  return paths
}

const repoint = (fromReal: string, to: string) => {
  let entries: string[] = []
  try {
    entries = fs.readdirSync(root())
  } catch {
    return
  }
  for (const entry of entries) {
    const candidate = path.join(root(), entry)
    if (!isLink(candidate)) continue
    let target: string
    try {
      target = fs.readlinkSync(candidate)
    } catch {
      continue
    }
    if (comparable(target.replace(/^\\\\\?\\/, "")) !== comparable(fromReal)) continue
    try {
      removeLink(candidate)
      tryLink(to, candidate)
    } catch {}
  }
}

export type Settlement =
  | { readonly kind: "unchanged" }
  | { readonly kind: "moved"; readonly from: string; readonly to: string }
  | { readonly kind: "held"; readonly from: string; readonly to: string; readonly error: unknown }

export function settle(agentID: string, name: string | undefined): Settlement {
  const base = root()
  const slug = slugOf(name ?? "")
  const candidates = slug === "" || slug === agentID ? [agentID] : [slug, `${slug}-${agentID}`]
  const current = forAgent(agentID)
  const currentReal = realOf(current)
  for (const candidate of candidates) {
    const target = path.join(base, candidate)
    const targetReal = realOf(target)
    const ours = targetReal !== undefined && currentReal !== undefined && comparable(targetReal) === comparable(currentReal)
    if (targetReal !== undefined && !ours) continue
    if (ours && !isLink(target)) {
      folders.set(agentID, candidate)
      return { kind: "unchanged" }
    }
    if (currentReal === undefined) {
      folders.set(agentID, candidate)
      return { kind: "unchanged" }
    }
    if (ours) removeLink(target)
    try {
      fs.renameSync(currentReal, target)
    } catch (error) {
      if (ours) tryLink(currentReal, target)
      return { kind: "held", from: currentReal, to: target, error }
    }
    repoint(currentReal, target)
    tryLink(target, currentReal)
    const anchor = path.join(base, agentID)
    if (comparable(anchor) !== comparable(target) && !fs.existsSync(anchor)) tryLink(target, anchor)
    folders.set(agentID, candidate)
    return { kind: "moved", from: currentReal, to: target }
  }
  return { kind: "unchanged" }
}

export function forget(agentID: string): void {
  folders.delete(agentID)
}
