export * as InstanceRegistry from "./instance-registry"


import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Schema } from "effect"
import { isRecord } from "@novaclaw/schema/record"
import { Xdg } from "./util/xdg"

export interface Entry {
  readonly name: string
  readonly home: string
  readonly unknown?: Readonly<Record<string, unknown>>
}

export interface Registry {
  readonly version: number
  readonly entries: readonly Entry[]
  readonly unknown?: Readonly<Record<string, unknown>>
}

export const VERSION = 1

export const EMPTY: Registry = { version: VERSION, entries: [] }

const KNOWN_ENTRY_KEYS = new Set(["name", "home"])
const KNOWN_ROOT_KEYS = new Set(["version", "entries"])

const spare = (source: Record<string, unknown>, known: ReadonlySet<string>) => {
  const rest: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(source)) if (!known.has(key)) rest[key] = value
  return Object.keys(rest).length === 0 ? undefined : rest
}

export interface ParseResult {
  readonly registry: Registry
  readonly fromFuture: boolean
  readonly rejected: readonly string[]
}

export const parse = (input: unknown): ParseResult => {
  if (!isRecord(input)) return { registry: EMPTY, fromFuture: false, rejected: ["the file is not an object"] }
  const version = typeof input["version"] === "number" ? input["version"] : VERSION
  const rejected: string[] = []
  const raw = Array.isArray(input["entries"]) ? input["entries"] : []
  const seen = new Set<string>()
  const entries: Entry[] = []
  for (const [index, item] of raw.entries()) {
    if (!isRecord(item)) {
      rejected.push(`entry ${index} is not an object`)
      continue
    }
    const name = typeof item["name"] === "string" ? item["name"].trim() : ""
    const home = typeof item["home"] === "string" ? item["home"].trim() : ""
    if (name === "" || home === "") {
      rejected.push(`entry ${index} has no ${name === "" ? "name" : "home"}`)
      continue
    }
    const key = home.toLowerCase()
    if (seen.has(key)) {
      rejected.push(`entry ${index} ("${name}") repeats a home already registered`)
      continue
    }
    seen.add(key)
    const extra = spare(item, KNOWN_ENTRY_KEYS)
    entries.push({ name, home, ...(extra === undefined ? {} : { unknown: extra }) })
  }
  const extraRoot = spare(input, KNOWN_ROOT_KEYS)
  return {
    registry: { version, entries, ...(extraRoot === undefined ? {} : { unknown: extraRoot }) },
    fromFuture: version > VERSION,
    rejected,
  }
}

export const serialize = (registry: Registry): Record<string, unknown> => ({
  ...(registry.unknown ?? {}),
  version: VERSION,
  entries: registry.entries.map((entry) => ({ ...(entry.unknown ?? {}), name: entry.name, home: entry.home })),
})

export const upsert = (registry: Registry, entry: { readonly name: string; readonly home: string }): Registry => {
  const key = entry.home.trim().toLowerCase()
  const existing = registry.entries.find((candidate) => candidate.home.trim().toLowerCase() === key)
  const next = existing === undefined ? { ...entry } : { ...existing, name: entry.name }
  return {
    ...registry,
    entries: [...registry.entries.filter((candidate) => candidate.home.trim().toLowerCase() !== key), next],
  }
}

export const remove = (registry: Registry, home: string): Registry => {
  const key = home.trim().toLowerCase()
  return { ...registry, entries: registry.entries.filter((entry) => entry.home.trim().toLowerCase() !== key) }
}

export const EntryWire = Schema.Struct({ name: Schema.String, home: Schema.String })

export const machineConfigDir = (
  env: NodeJS.ProcessEnv = process.env,
  homedir: string | undefined = os.homedir(),
): string | undefined => {
  const { NOVACLAW_HOME: _ignored, ...rest } = env
  return Xdg.baseDirs([], rest as Record<string, string | undefined>, homedir, "novaclaw")?.config
}

export const FILE_NAME = "instances.json"

export const location = (env?: NodeJS.ProcessEnv, homedir?: string): string | undefined => {
  const dir = machineConfigDir(env, homedir)
  return dir === undefined ? undefined : path.join(dir, FILE_NAME)
}

export type Reachability = "ready" | "empty" | "unreachable"

export const describeHome = (home: string, statSync: (p: string) => boolean = existsSafely): Reachability => {
  if (!statSync(home)) return "unreachable"
  return statSync(path.join(home, "data")) ? "ready" : "empty"
}

const existsSafely = (target: string) => {
  try {
    return fs.existsSync(target)
  } catch {
    return false
  }
}

export interface Discovered extends Entry {
  readonly reachability: Reachability
}

export const list = (input?: {
  readonly env?: NodeJS.ProcessEnv
  readonly homedir?: string
  readonly readFile?: (p: string) => string | undefined
  readonly exists?: (p: string) => boolean
}): { readonly registry: Registry; readonly instances: readonly Discovered[]; readonly path?: string } => {
  const file = location(input?.env, input?.homedir)
  if (file === undefined) return { registry: EMPTY, instances: [] }
  const read = input?.readFile ?? ((p: string) => (existsSafely(p) ? readSafely(p) : undefined))
  const raw = read(file)
  if (raw === undefined) return { registry: EMPTY, instances: [], path: file }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { registry: EMPTY, instances: [], path: file }
  }
  const { registry } = parse(parsed)
  const exists = input?.exists ?? existsSafely
  return {
    registry,
    path: file,
    instances: registry.entries.map((entry) => ({ ...entry, reachability: describeHome(entry.home, exists) })),
  }
}

const readSafely = (target: string) => {
  try {
    return fs.readFileSync(target, "utf8")
  } catch {
    return undefined
  }
}
