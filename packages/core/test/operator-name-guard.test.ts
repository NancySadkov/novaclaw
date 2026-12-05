import { describe, expect, test } from "bun:test"
import { readFileSync, readdirSync } from "node:fs"
import path from "node:path"
import { stripComments } from "./lib/source-scan"

const PACKAGES = path.join(import.meta.dir, "..", "..")
const ROOTS = ["core/src", "server/src", "app/src", "desktop/src", "novaclaw/src", "ui/src"]

const sources = (dir: string): string[] => {
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return []
  }
  return entries.flatMap((entry) => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : sources(full)
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [full] : []
  })
}

const scan = ROOTS.flatMap((root) => sources(path.join(PACKAGES, root))).map((file) => {
  const label = path.relative(PACKAGES, file).split(path.sep).join("/")
  return { label, text: stripComments(readFileSync(file, "utf8"), label) }
})

describe("the operator is called by the name they gave, never by the account the server runs under", () => {
  test("🔴 only the one resolver may fall back to the server's login name", () => {
    const callers = scan
      .filter((file) => /\bsystemName\b/.test(file.text) && file.label !== "core/src/operator/system.ts")
      .map((file) => file.label)
    expect(callers).toEqual(["core/src/agent-config-store.ts"])
  })

  test("🔴 a login name is read only where a login is what is needed, never to address a person", () => {
    const readers = scan
      .filter((file) => /\buserInfo\(\)/.test(file.text))
      .map((file) => file.label)
      .sort()
    expect(readers).toEqual([
      "core/src/operator/system.ts",
      "core/src/train/box.ts",
      "desktop/src/main/account-name.ts",
      "desktop/src/main/device-executor.ts",
      "desktop/src/main/shell-env.ts",
      "novaclaw/src/config/managed.ts",
    ])
  })

  test("🔴 the owner colleague's name is set in one place, after what the operator entered is applied", () => {
    const writers = scan
      .filter((file) => /OWNER_ID\s*,\s*\(\s*\w+\s*\)\s*=>\s*\{[^}]*\.name\s*=/.test(file.text))
      .map((file) => file.label)
    expect(writers).toEqual(["core/src/config/plugin/agent.ts"])
  })
})
