import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"

const PAGES = path.resolve(import.meta.dir)
const COMPOSER = path.resolve(import.meta.dir, "..", "components", "composer")

const sources = (root: string): string[] =>
  fs
    .readdirSync(root, { recursive: true, encoding: "utf8" })
    .map((entry) => entry.split(path.sep).join("/"))
    .filter((rel) => /\.tsx$/.test(rel))
    .map((rel) => path.join(root, rel))

describe("layout shells clip without becoming scroll containers", () => {
  test("no page uses overflow-hidden, which focus and scrollIntoView can silently scroll", () => {
    const offenders = sources(PAGES).filter((file) => /\boverflow-hidden\b/.test(fs.readFileSync(file, "utf8")))
    expect(offenders.map((file) => path.relative(PAGES, file))).toEqual([])
  })

  test("composer popups are portalled, never absolutely positioned inside the clipped composer", () => {
    const interactiveOverhang = (classes: string) =>
      /\babsolute\b/.test(classes) &&
      /\b(bottom-full|top-full)\b/.test(classes) &&
      !/\bpointer-events-none\b/.test(classes)
    const offenders = sources(COMPOSER).filter((file) =>
      [...fs.readFileSync(file, "utf8").matchAll(/"([^"]*)"/g)].some((match) => interactiveOverhang(match[1] ?? "")),
    )
    expect(offenders.map((file) => path.relative(COMPOSER, file))).toEqual([])
  })

  test("a closed terminal panel clips its content so it cannot extend the session column", () => {
    const panel = fs.readFileSync(path.join(PAGES, "session", "terminal-panel.tsx"), "utf8")
    expect(panel).toContain('"overflow-clip": !opened()')
  })
})
