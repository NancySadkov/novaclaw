import { describe, expect, test } from "bun:test"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative, sep } from "node:path"
import { sameDirectory } from "./path-key"

const root = join(import.meta.dir, "..")

const sourceFiles = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return sourceFiles(path)
    return /\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name) ? [path] : []
  })

const directoryOperand = String.raw`[\w.?]*?(?:[Dd]irectory|dir|worktree)`
const rawComparison = new RegExp(
  String.raw`(?:^|[^\w.])${directoryOperand}\s*[!=]==|[!=]==\s*${directoryOperand}(?![\w(])`,
)
const nonPath = /[!=]==\s*(?:undefined|null|"[^"]*")|(?:undefined|null|"[^"]*")\s*[!=]==/

const offenders = () =>
  sourceFiles(root).flatMap((file) => {
    if (relative(root, file).endsWith(join("utils", "path-key.ts"))) return []
    return readFileSync(file, "utf8")
      .split("\n")
      .map((line, index) => ({ line, number: index + 1 }))
      .filter(({ line }) => rawComparison.test(line) && !nonPath.test(line))
      .filter(({ line }) => !line.includes("sameDirectory"))
      .map(({ line, number }) => `${relative(root, file).split(sep).join("/")}:${number}: ${line.trim()}`)
  })

describe("directory comparisons", () => {
  test("two spellings of one folder are the same directory", () => {
    expect(sameDirectory("C:\\Users\\nangl\\d\\nes-doom", "C:/Users/nangl/d/nes-doom/")).toBe(true)
    expect(sameDirectory("C:\\Users\\nangl\\d\\nes-doom", "C:\\Users\\nangl\\d\\llm")).toBe(false)
  })

  test("🔴 directories are compared through sameDirectory, never raw equality", () => {
    expect(offenders()).toEqual([])
  })
})
