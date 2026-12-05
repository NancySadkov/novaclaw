import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"

const PACKAGES = path.resolve(import.meta.dir, "..", "..")
const SCANNED = ["core/src", "novaclaw/src", "server/src"]
const HELPER = path.join("core", "src", "util", "directory.ts")
const RECURSIVE_MKDIR = /\b(?:mkdirSync|mkdir|makeDirectory)\s*\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*?recursive\s*:/g

const sources = (folder: string): string[] =>
  fs.readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(folder, entry.name)
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : sources(full)
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [full] : []
  })

describe("folders are made through Directory, never by a recursive mkdir", () => {
  test("no source in a Bun package makes a folder with a recursive mkdir of its own", () => {
    const found = SCANNED.flatMap((folder) => sources(path.join(PACKAGES, folder)))
      .filter((file) => path.relative(PACKAGES, file) !== HELPER)
      .flatMap((file) => {
        const text = fs.readFileSync(file, "utf8")
        return [...text.matchAll(RECURSIVE_MKDIR)].map(
          (match) => `${path.relative(PACKAGES, file)}:${text.slice(0, match.index).split("\n").length}`,
        )
      })
    expect(
      found,
      "Bun's recursive mkdir throws EEXIST for some existing folders on Windows (Downloads with a sandbox ACL). " +
        "Use Directory.ensureSync / Directory.ensure / Directory.ensureEffect from core/src/util/directory.ts",
    ).toEqual([])
  })
})
