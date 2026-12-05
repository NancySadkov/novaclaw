import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"

const SETTINGS_DIR = import.meta.dir
const tabSources = [
  ...fs
    .readdirSync(SETTINGS_DIR)
    .filter((file) => file.endsWith(".tsx"))
    .map((file) => path.join(SETTINGS_DIR, file)),
  path.join(SETTINGS_DIR, "..", "settings-keybinds.tsx"),
]

describe("settings tabs keep their gutter", () => {
  test("🔴 a tab with a settings-v2 header wraps its content in settings-v2-tab-body", () => {
    const withHeader = tabSources.filter((file) => /settings-v2-tab-header\b/.test(fs.readFileSync(file, "utf8")))
    expect(withHeader.length).toBeGreaterThan(5)
    const flush = withHeader
      .filter((file) => !/settings-v2-tab-body\b/.test(fs.readFileSync(file, "utf8")))
      .map((file) => path.basename(file))
    expect(flush).toEqual([])
  })
})
