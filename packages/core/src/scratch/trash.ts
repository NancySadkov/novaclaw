export * as ScratchTrash from "./trash"

import { Directory } from "../util/directory"
import fs from "node:fs/promises"
import type { Stats } from "node:fs"
import path from "node:path"
import { execFile } from "node:child_process"
import { randomUUID } from "node:crypto"
import { Git } from "../git"
import { SAVED_FOLDER } from "../scratch"

export const LIST_NAME = "trash-list.txt"
const GIT_ENTRY = ".git"

const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT"

const stat = async (target: string) =>
  fs.lstat(target).catch((error) => {
    if (missing(error)) return undefined
    throw error
  })

export const lastChange = (info: Stats) => Math.max(info.mtimeMs, info.birthtimeMs)

const inside = (folder: string, target: string) => {
  const relative = path.relative(folder, target)
  return relative !== "" && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
}

const git = (directory: string, args: readonly string[]) =>
  new Promise<string | undefined>((resolve) => {
    let binary: string
    try {
      binary = Git.binary()
    } catch {
      return resolve(undefined)
    }
    execFile(binary, ["-C", directory, ...args], { windowsHide: true, timeout: 120_000 }, (error, stdout) =>
      resolve(error ? undefined : stdout.trim()),
    )
  })

export const isTreeEntry = (entry: string) => entry.endsWith(path.sep)

export async function open(folder: string) {
  const root = path.resolve(folder)
  const rootStat = await stat(root)
  if (!rootStat) return undefined
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink() || path.relative(root, await fs.realpath(root)) !== "")
    throw new Error(`Scratch folder must be a real directory: ${root}`)
  const list = path.join(root, LIST_NAME)
  const saved = path.join(root, SAVED_FOLDER)
  const keptForGood = (target: string) => target === saved || inside(saved, target)
  const validateRoot = async () => {
    const current = await stat(root)
    if (
      !current ||
      !current.isDirectory() ||
      current.isSymbolicLink() ||
      current.ino !== rootStat.ino ||
      current.dev !== rootStat.dev ||
      path.relative(root, await fs.realpath(root)) !== ""
    )
      throw new Error(`Scratch folder changed during cleanup: ${root}`)
  }

  const realDirectory = async (directory: string) => {
    const info = await stat(directory)
    if (!info || !info.isDirectory() || info.isSymbolicLink()) return undefined
    if (path.relative(directory, await fs.realpath(directory)) !== "") return undefined
    return info
  }

  const insideEntry = async (target: string, kind: "file" | "directory") => {
    if (!path.isAbsolute(target) || path.resolve(target) !== target || !inside(root, target)) return undefined
    await validateRoot()
    if (await isGitTree(root)) return undefined
    const segments = path.relative(root, target).split(path.sep)
    let cursor = root
    for (let index = 0; index < segments.length; index++) {
      cursor = path.join(cursor, segments[index]!)
      const info = await stat(cursor)
      if (!info || info.isSymbolicLink()) return undefined
      if (index === segments.length - 1) return (kind === "file" ? info.isFile() : info.isDirectory()) ? info : undefined
      if (!info.isDirectory()) return undefined
      if (await isGitTree(cursor)) return undefined
    }
    return undefined
  }

  const mentions = (references: readonly string[], target: string) => {
    const relative = path.relative(root, target)
    const spellings = [target, relative].flatMap((spelling) => [spelling, spelling.replaceAll("\\", "/")])
    return references.some((text) => spellings.some((spelling) => text.toLowerCase().includes(spelling.toLowerCase())))
  }

  const gitEntry = (directory: string) => stat(path.join(directory, GIT_ENTRY))
  const isGitTree = async (directory: string) => (await gitEntry(directory)) !== undefined
  const isLinkedWorktree = async (directory: string) => (await gitEntry(directory))?.isFile() === true

  const usedSince = async (directory: string, cutoff: number, references: readonly string[]): Promise<boolean> => {
    if (!(await realDirectory(directory))) return true
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue
      const target = path.join(directory, entry.name)
      const info = await stat(target)
      if (!info || info.isSymbolicLink()) continue
      if (info.isDirectory()) {
        if (await usedSince(target, cutoff, references)) return true
      } else if (lastChange(info) > cutoff || mentions(references, target)) return true
    }
    return false
  }

  const idleWorktree = async (directory: string, cutoff: number, references: readonly string[]) =>
    (await isLinkedWorktree(directory)) && !(await usedSince(directory, cutoff, references))

  const removeWorktree = async (directory: string) => {
    if ((await git(directory, ["status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none"])) !== "")
      return false
    const keeper = await git(directory, [
      "for-each-ref",
      "--contains",
      "HEAD",
      "--count=1",
      "--format=%(refname)",
      "refs/heads",
      "refs/remotes",
      "refs/tags",
    ])
    if (!keeper) return false
    const common = await git(directory, ["rev-parse", "--path-format=absolute", "--git-common-dir"])
    if (!common || inside(directory, path.resolve(common))) return false
    await validateRoot()
    return (await git(common, ["worktree", "remove", directory])) !== undefined
  }

  const read = async () => {
    await validateRoot()
    const info = await stat(list)
    if (!info) return []
    if (!info.isFile() || info.isSymbolicLink()) throw new Error(`Trash list must be a regular file: ${list}`)
    return (await fs.readFile(list, "utf8")).split(/\r?\n/).filter((line) => line !== "")
  }

  const pruneEmpty = async (cutoff: number, emptied: ReadonlySet<string>) => {
    const visit = async (directory: string): Promise<boolean> => {
      await validateRoot()
      const info = await realDirectory(directory)
      if (!info || (await isGitTree(directory))) return false
      const quiet = lastChange(info) <= cutoff || emptied.has(directory)
      let empty = true
      for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
        const target = path.join(directory, entry.name)
        if (entry.isDirectory() && !entry.isSymbolicLink() && (await visit(target))) continue
        empty = false
      }
      if (!empty || !quiet || directory === root || keptForGood(directory)) return false
      return fs.rmdir(directory).then(
        () => true,
        () => false,
      )
    }
    await visit(root)
  }

  const removeListed = async (cutoff: number, references: readonly string[] = []) => {
    const removed: string[] = []
    const emptied = new Set<string>()
    for (const entry of new Set(await read())) {
      if (isTreeEntry(entry)) {
        const directory = entry.slice(0, -1)
        if (keptForGood(path.resolve(directory)) || !(await insideEntry(directory, "directory"))) continue
        if (!(await idleWorktree(directory, cutoff, references))) continue
        if (await removeWorktree(directory)) {
          removed.push(entry)
          emptied.add(path.dirname(directory))
        }
        continue
      }
      if (path.resolve(entry) === list || keptForGood(path.resolve(entry))) continue
      const info = await insideEntry(entry, "file")
      if (!info || lastChange(info) > cutoff || mentions(references, entry)) continue
      await fs.unlink(entry).catch((error) => {
        if (!missing(error)) throw error
      })
      removed.push(entry)
      emptied.add(path.dirname(entry))
    }
    await pruneEmpty(cutoff, emptied)
    return removed
  }

  const scan = async (cutoff: number, references: readonly string[] = []) => {
    const entries: string[] = []
    const visit = async (directory: string): Promise<void> => {
      await validateRoot()
      if (!(await realDirectory(directory))) return
      if (directory !== root && (await isGitTree(directory))) {
        if (await idleWorktree(directory, cutoff, references)) entries.push(directory + path.sep)
        return
      }
      for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
        if (/[\r\n]/.test(entry.name) || entry.isSymbolicLink()) continue
        const target = path.join(directory, entry.name)
        if (target === list || keptForGood(target)) continue
        const info = await stat(target)
        if (!info || info.isSymbolicLink()) continue
        if (info.isDirectory()) await visit(target)
        else if (info.isFile() && lastChange(info) <= cutoff && !mentions(references, target)) entries.push(target)
      }
    }
    if (await isGitTree(root)) return []
    await visit(root)
    return entries.sort()
  }

  const write = async (entries: readonly string[]) => {
    await read()
    const temporary = path.join(root, `.trash-list-${randomUUID()}.tmp`)
    try {
      await fs.writeFile(temporary, entries.length ? entries.join("\n") + "\n" : "", { flag: "wx" })
      await validateRoot()
      await fs.rename(temporary, list)
    } finally {
      await fs.unlink(temporary).catch((error) => {
        if (!missing(error)) throw error
      })
    }
  }

  const ensureSaved = () => Directory.ensure(saved)

  return { list, saved, read, removeListed, scan, write, ensureSaved }
}
