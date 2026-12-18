import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { runJs, type JsFiles } from "./js-run"

let home = ""
let project = ""
let scratch = ""
let outside = ""
let plugins = ""

beforeAll(() => {
  home = mkdtempSync(path.join(tmpdir(), "js-files-"))
  project = path.join(home, "project")
  scratch = path.join(home, "scratch")
  outside = path.join(home, "outside")
  plugins = path.join(project, "plugins")
  for (const folder of [project, scratch, outside, plugins]) mkdirSync(folder, { recursive: true })
  writeFileSync(path.join(project, "persona.json"), JSON.stringify({ personality: ["a", "b", "c"] }))
  writeFileSync(path.join(outside, "secret.txt"), "not yours")
})

afterAll(() => rmSync(home, { recursive: true, force: true }))

const confined = (): JsFiles => ({ directory: project, full: false, roots: [project, scratch], doors: [plugins] })

describe("the js tool's files", () => {
  test("reads, writes and requires JSON inside the officer's own folders, written as node code", async () => {
    const run = await runJs(
      [
        "const d = require('./persona.json');",
        "console.log(d.personality.length);",
        "const fs = require('node:fs');",
        "fs.writeFileSync('notes/count.txt', String(d.personality.length));",
        "fs.appendFileSync('notes/count.txt', ' items');",
        `fs.writeFileSync(${JSON.stringify(path.join(scratch, "plan.md"))}, "# plan");`,
        "console.log(fs.existsSync('notes/count.txt'), fs.readdirSync('notes').join(','));",
        "fs.readFileSync('notes/count.txt')",
      ].join("\n"),
      { files: confined() },
    )
    expect(run).toEqual({ ok: true, result: "3 items", logs: ["3", "true count.txt"] })
    expect(readFileSync(path.join(project, "notes", "count.txt"), "utf8")).toBe("3 items")
    expect(readFileSync(path.join(scratch, "plan.md"), "utf8")).toBe("# plan")
  })

  test("refuses every folder its read and write tools may not use, and says which folders it may", async () => {
    const attempts = [
      `fs.readFileSync(${JSON.stringify(path.join(outside, "secret.txt"))})`,
      `fs.writeFileSync(${JSON.stringify(path.join(outside, "planted.txt"))}, "x")`,
      `fs.writeFileSync('../outside/planted.txt', "x")`,
      `fs.writeFileSync('plugins/evil.js', "x")`,
      `require('child_process')`,
    ]
    const run = await runJs(
      attempts.map((attempt) => `try { ${attempt}; console.log("ran") } catch (refused) { console.log(refused.message) }`).join("\n"),
      { files: confined() },
    )
    expect(run.ok).toBe(true)
    expect(run.logs[0]).toContain("is outside the folders you may read")
    expect(run.logs[0]).toContain(project)
    expect(run.logs[1]).toContain("is outside the folders you may change")
    expect(run.logs[2]).toContain("is outside the folders you may change")
    expect(run.logs[3]).toContain("holds plugins")
    expect(run.logs[4]).toContain("run python or node through the shell")
    expect(existsSync(path.join(outside, "planted.txt"))).toBe(false)
    expect(existsSync(path.join(plugins, "evil.js"))).toBe(false)
  })

  test("full access opens every folder but still never the plugin folders", async () => {
    const run = await runJs(
      [
        `fs.writeFileSync(${JSON.stringify(path.join(outside, "allowed.txt"))}, "ok");`,
        `try { fs.writeFileSync('plugins/evil.js', "x") } catch (refused) { console.log(refused.message) }`,
        `fs.readFileSync(${JSON.stringify(path.join(outside, "secret.txt"))})`,
      ].join("\n"),
      { files: { ...confined(), full: true } },
    )
    expect(run.ok).toBe(true)
    if (run.ok) expect(run.result).toBe("not yours")
    expect(run.logs[0]).toContain("holds plugins")
    expect(readFileSync(path.join(outside, "allowed.txt"), "utf8")).toBe("ok")
  })

  test("the file functions hand no way out of the sandbox", async () => {
    const run = await runJs(
      [
        `console.log(fs.readFileSync.constructor("return typeof process")());`,
        `try { fs.readFileSync('missing.txt') } catch (refused) { console.log(refused.constructor.constructor("return typeof process")()) }`,
        `console.log(require.constructor("return typeof process")());`,
      ].join("\n"),
      { files: confined() },
    )
    expect(run).toEqual({ ok: true, result: "undefined", logs: ["undefined", "undefined", "undefined"] })
  })

  test("without files, require still answers with where to go instead", async () => {
    const run = await runJs(`try { require('./persona.json') } catch (refused) { refused.message }`)
    expect(run.ok).toBe(true)
    if (run.ok) expect(run.result).toContain("run python or node through the shell")
  })
})
