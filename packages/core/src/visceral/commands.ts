export * as VisceralCommands from "./commands"

import { readdir, stat } from "node:fs/promises"
import path from "node:path"

export const BIN = "bin"
const COMMAND_NAME = /^[A-Za-z0-9][\w.+-]*$/
const WINDOWS_RUNNABLE = new Set([".exe", ".com", ".bat", ".cmd"])

interface Listing {
  readonly mtimeMs: number
  readonly readAtMs: number
  readonly names: readonly string[]
}

const SETTLED_MS = 2_000

const listings = new Map<string, Listing>()

const statOf = (target: string) => stat(target).catch(() => undefined)

const commandName = async (file: string, platform: NodeJS.Platform, folder: string): Promise<string | undefined> => {
  if (platform !== "win32") {
    const found = await statOf(path.join(folder, file))
    return found !== undefined && found.isFile() && (found.mode & 0o111) !== 0 ? file : undefined
  }
  const extension = path.extname(file).toLowerCase()
  if (WINDOWS_RUNNABLE.has(extension)) return file.slice(0, -extension.length).toLowerCase()
  if (extension !== "") return undefined
  return (await statOf(path.join(folder, file)))?.isFile() === true ? file.toLowerCase() : undefined
}

export const namesIn = async (folder: string, platform: NodeJS.Platform = process.platform): Promise<readonly string[]> => {
  const folderStat = await statOf(folder)
  if (folderStat === undefined || !folderStat.isDirectory()) return []
  const known = listings.get(folder)
  if (known !== undefined && known.mtimeMs === folderStat.mtimeMs && known.readAtMs - known.mtimeMs > SETTLED_MS)
    return known.names
  const readAtMs = Date.now()
  const files = await readdir(folder).catch((): string[] => [])
  const named = await Promise.all(files.map((file) => commandName(file, platform, folder)))
  const names = named.filter((name): name is string => name !== undefined && COMMAND_NAME.test(name))
  listings.set(folder, { mtimeMs: folderStat.mtimeMs, readAtMs, names })
  return names
}

export const binOf = (scratchFolder: string): string => path.join(scratchFolder, BIN)

export const pathWith = (bin: string, existing: string | undefined): string =>
  [bin, ...(existing ?? "").split(path.delimiter).filter((entry) => entry !== "" && entry !== bin)].join(path.delimiter)

export const index = async (searchPath: string, platform: NodeJS.Platform = process.platform): Promise<readonly string[]> => {
  const folders = [...new Set(searchPath.split(path.delimiter).filter((folder) => folder !== ""))]
  const listed = await Promise.all(folders.map((folder) => namesIn(folder, platform)))
  return [...new Set(listed.flat())].sort()
}
