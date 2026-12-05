export * as Trash from "./trash"

import { Directory } from "./util/directory"
import fs from "fs/promises"
import path from "path"
import { Global } from "./global"
import { TrashSettings } from "./trash-settings"


export const DEFAULT_TTL_MS = TrashSettings.DEFAULT_RETENTION_DAYS * 24 * 3600 * 1000

export interface Entry {
  readonly id: string
  readonly originalPath: string
  readonly trashedAt: number
  readonly type: "file" | "directory"
}

export interface Options {
  readonly root?: string
  readonly now?: () => Date
  readonly renameFn?: (from: string, to: string) => Promise<void>
  readonly purgeRmFn?: (target: string) => Promise<void>
  readonly writeEntryFn?: (target: string, contents: string) => Promise<void>
}

const trashRoot = (options?: Options) => options?.root ?? path.join(Global.Path.data, "trash")

const ID_PATTERN = /^\d{4}-\d{2}-\d{2}\/\d+-[^/\\]+$/
export const isValidId = (id: string) => ID_PATTERN.test(id) && !id.includes("..")

const dateDir = (date: Date) => date.toISOString().slice(0, 10)

async function move(from: string, to: string, options?: Options) {
  const rename = options?.renameFn ?? fs.rename
  try {
    await rename(from, to)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error
    await fs.cp(from, to, { recursive: true })
    await fs.rm(from, { recursive: true, force: true })
  }
}

async function sweepRetention(options?: Options): Promise<void> {
  await purgeExpired(TrashSettings.maxAgeMs(), options).catch(() => {})
}

export async function trashPath(originalAbs: string, options?: Options): Promise<Entry> {
  await sweepRetention(options)
  const stat = await fs.stat(originalAbs)
  const now = (options?.now ?? (() => new Date()))()
  const root = trashRoot(options)
  const day = dateDir(now)
  const basename = path.basename(originalAbs)

  let entryName = `${now.getTime()}-${basename}`
  let dir = path.join(root, day, entryName)
  for (let attempt = 2; await exists(dir); attempt++) {
    entryName = `${now.getTime()}-${attempt}-${basename}`
    dir = path.join(root, day, entryName)
  }

  const entry: Entry = {
    id: `${day}/${entryName}`,
    originalPath: path.resolve(originalAbs),
    trashedAt: now.getTime(),
    type: stat.isDirectory() ? "directory" : "file",
  }

  await Directory.ensure(dir)
  const writeEntry =
    options?.writeEntryFn ?? ((target: string, contents: string) => fs.writeFile(target, contents, "utf8"))
  await writeEntry(path.join(dir, "entry.json"), JSON.stringify(entry, null, 2))
  try {
    await move(originalAbs, path.join(dir, "payload"), options)
  } catch (error) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined)
    throw error
  }
  return entry
}

export async function listTrash(options?: Options): Promise<Entry[]> {
  const root = trashRoot(options)
  const entries: Entry[] = []
  for (const day of await readdirSafe(root)) {
    for (const name of await readdirSafe(path.join(root, day))) {
      const raw = await fs.readFile(path.join(root, day, name, "entry.json"), "utf8").catch(() => undefined)
      if (!raw) continue
      try {
        entries.push(JSON.parse(raw) as Entry)
      } catch {
        // A torn write mid-crash — skip rather than fail the whole listing.
      }
    }
  }
  return entries.sort((a, b) => b.trashedAt - a.trashedAt)
}

export async function restore(id: string, input?: { overwrite?: boolean }, options?: Options): Promise<string> {
  if (!isValidId(id)) throw new Error(`Invalid trash id: ${id}`)
  const dir = path.join(trashRoot(options), id)
  const raw = await fs.readFile(path.join(dir, "entry.json"), "utf8")
  const entry = JSON.parse(raw) as Entry

  let target = entry.originalPath
  if (!input?.overwrite && (await exists(target))) {
    const now = (options?.now ?? (() => new Date()))()
    target = `${entry.originalPath}.restored-${now.getTime()}`
  }
  await Directory.ensure(path.dirname(target))
  await move(path.join(dir, "payload"), target, options)
  await fs.rm(dir, { recursive: true, force: true })
  await sweepRetention(options)
  return target
}

export async function purgeExpired(ttlMs: number = TrashSettings.maxAgeMs(), options?: Options): Promise<void> {
  const root = trashRoot(options)
  const now = (options?.now ?? (() => new Date()))()
  const cutoff = dateDir(new Date(now.getTime() - ttlMs))
  const rm = options?.purgeRmFn ?? ((target: string) => fs.rm(target, { recursive: true, force: true }))
  for (const day of await readdirSafe(root)) {
    if (day < cutoff) await rm(path.join(root, day))
  }
}

async function exists(p: string) {
  return fs
    .access(p)
    .then(() => true)
    .catch(() => false)
}

async function readdirSafe(p: string) {
  return fs.readdir(p).catch(() => [] as string[])
}
