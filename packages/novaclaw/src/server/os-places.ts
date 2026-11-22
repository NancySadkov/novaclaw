import fs from "fs/promises"
import path from "path"


export type Place = { name: string; path: string }

const CONVENTIONAL = ["Desktop", "Documents", "Downloads", "Pictures", "Music", "Videos"] as const

export function parseXdgUserDirs(text: string, home: string): Place[] {
  const places: Place[] = []
  for (const line of text.split("\n")) {
    const match = /^\s*XDG_([A-Z]+)_DIR\s*=\s*"([^"]+)"\s*$/.exec(line)
    if (!match) continue
    const resolved = match[2]!.replace(/^\$HOME/, home)
    if (resolved === home || !resolved) continue
    const name = match[1]!
    places.push({ name: name.charAt(0) + name.slice(1).toLowerCase(), path: resolved })
  }
  return places
}

export function parseGtkBookmarks(text: string): Place[] {
  const places: Place[] = []
  for (const line of text.split("\n")) {
    const trimmed = line.trim()
    if (!trimmed.startsWith("file://")) continue
    const space = trimmed.indexOf(" ")
    const uri = space === -1 ? trimmed : trimmed.slice(0, space)
    const label = space === -1 ? "" : trimmed.slice(space + 1).trim()
    let decoded: string
    try {
      decoded = decodeURIComponent(uri.slice("file://".length))
    } catch {
      continue
    }
    if (!decoded) continue
    places.push({ name: label || path.basename(decoded) || decoded, path: decoded })
  }
  return places
}

const exists = (target: string) =>
  fs.stat(target).then(
    (stat) => stat.isDirectory(),
    () => false,
  )

const readSafe = (target: string) => fs.readFile(target, "utf8").catch(() => undefined)

export function dedupePlaces(places: Place[], platform: string = process.platform): Place[] {
  const seen = new Set<string>()
  const result: Place[] = []
  for (const place of places) {
    const key = platform === "win32" ? place.path.toLowerCase() : place.path
    if (seen.has(key)) continue
    seen.add(key)
    result.push(place)
  }
  return result
}

export async function probePlaces(home: string): Promise<Place[]> {
  if (!home) return []
  const candidates: Place[] = []
  if (process.platform === "linux") {
    const xdg = await readSafe(path.join(home, ".config", "user-dirs.dirs"))
    if (xdg) candidates.push(...parseXdgUserDirs(xdg, home))
  }
  for (const name of CONVENTIONAL) candidates.push({ name, path: path.join(home, name) })
  if (process.platform === "linux") {
    const gtk = await readSafe(path.join(home, ".config", "gtk-3.0", "bookmarks"))
    if (gtk) candidates.push(...parseGtkBookmarks(gtk))
  }
  const deduped = dedupePlaces(candidates)
  const checks = await Promise.all(deduped.map((place) => exists(place.path)))
  return deduped.filter((_, index) => checks[index]).slice(0, 16)
}

export function rootsFromDriveMask(mask: number): string[] {
  const roots: string[] = []
  for (let index = 0; index < 26; index++) {
    if ((mask >>> index) & 1) roots.push(`${String.fromCharCode(65 + index)}:${path.win32.sep}`)
  }
  return roots
}

let readLogicalDrives: (() => number) | undefined

function logicalDriveMask(): number {
  if (!readLogicalDrives) {
    if (typeof Bun === "undefined") return 0
    try {
      const { dlopen } = require("bun:ffi") as typeof import("bun:ffi")
      const kernel32 = dlopen("kernel32.dll", { GetLogicalDrives: { args: [], returns: "u32" } })
      readLogicalDrives = () => kernel32.symbols.GetLogicalDrives()
    } catch {
      return 0
    }
  }
  return readLogicalDrives()
}

export function driveRoots(home: string, platform: string = process.platform): string[] {
  if (platform !== "win32") return ["/"]
  const roots = rootsFromDriveMask(logicalDriveMask())
  if (roots.length > 0) return roots
  const homeRoot = path.win32.parse(home).root
  return homeRoot ? [homeRoot.toUpperCase()] : []
}

export * as OsPlaces from "./os-places"
