import { describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, existsSync, writeFileSync, mkdirSync, symlinkSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { ExitIntent } from "./exit-intent"


const tmp = () => mkdtempSync(path.join(os.tmpdir(), "intent-"))
const WATCHED = (dir: string) => ({ NOVACLAW_WATCHDOG_STATE: dir })

describe("stateDir", () => {
  test("absent env means nothing is supervising", () => {
    expect(ExitIntent.stateDir({})).toBeUndefined()
  })

  test("an empty value is not a directory", () => {
    expect(ExitIntent.stateDir({ NOVACLAW_WATCHDOG_STATE: "" })).toBeUndefined()
  })

  test("a set value inside an explicit trusted root is the state directory", () => {
    const root = tmp()
    const dir = path.join(root, "watchdog")
    expect(ExitIntent.stateDir(WATCHED(dir), [root])).toBe(dir)
    rmSync(root, { recursive: true, force: true })
  })

  test("a relative or sibling path cannot acquire write authority from the environment", () => {
    const parent = tmp()
    const root = path.join(parent, "allowed")
    mkdirSync(root)
    expect(ExitIntent.stateDir(WATCHED("relative/watchdog"), [root])).toBeUndefined()
    expect(ExitIntent.stateDir(WATCHED(path.join(parent, "sibling")), [root])).toBeUndefined()
    rmSync(parent, { recursive: true, force: true })
  })

  test("the default policy rejects a filesystem root", () => {
    const root = path.parse(os.tmpdir()).root
    expect(ExitIntent.stateDir(WATCHED(root))).toBeUndefined()
  })

  test("canonical containment rejects a directory symlink that escapes its trusted root", () => {
    const parent = tmp()
    const root = path.join(parent, "allowed")
    const outside = path.join(parent, "outside")
    mkdirSync(root)
    mkdirSync(outside)
    const link = path.join(root, "escape")
    symlinkSync(outside, link, process.platform === "win32" ? "junction" : "dir")
    expect(ExitIntent.stateDir(WATCHED(path.join(link, "watchdog")), [root])).toBeUndefined()
    rmSync(parent, { recursive: true, force: true })
  })
})

describe("settle", () => {
  test("unsupervised: returns the historical code and writes NOTHING", () => {
    const dir = tmp()
    expect(ExitIntent.settle({ kind: "shutdown" }, 0, {})).toBe(0)
    expect(existsSync(path.join(dir, "exit-intent.json"))).toBe(false)
    rmSync(dir, { recursive: true, force: true })
  })

  test("unsupervised: a non-zero historical code is preserved too", () => {
    expect(ExitIntent.settle({ kind: "shutdown" }, 3, {})).toBe(3)
  })

  test("supervised: returns the reserved code and writes the document", () => {
    const dir = tmp()
    expect(ExitIntent.settle({ kind: "shutdown" }, 0, WATCHED(dir), [dir])).toBe(ExitIntent.EXIT_CODE)
    expect(JSON.parse(readFileSync(path.join(dir, "exit-intent.json"), "utf8"))).toEqual({ kind: "shutdown" })
    rmSync(dir, { recursive: true, force: true })
  })

  test("an untrusted environment path falls back without creating protocol files", () => {
    const parent = tmp()
    const root = path.join(parent, "allowed")
    const outside = path.join(parent, "outside")
    mkdirSync(root)
    expect(ExitIntent.settle({ kind: "shutdown" }, 4, WATCHED(outside), [root])).toBe(4)
    expect(existsSync(outside)).toBe(false)
    rmSync(parent, { recursive: true, force: true })
  })

  test("supervised: a dormant intent carries its absolute wake time", () => {
    const dir = tmp()
    const wakeAtMs = 1787961234567
    expect(ExitIntent.settle({ kind: "dormant", wakeAtMs }, 0, WATCHED(dir), [dir])).toBe(ExitIntent.EXIT_CODE)
    expect(JSON.parse(readFileSync(path.join(dir, "exit-intent.json"), "utf8"))).toEqual({
      kind: "dormant",
      wakeAtMs,
    })
    rmSync(dir, { recursive: true, force: true })
  })

  test("a write that cannot succeed falls back to the historical code", () => {
    const dir = tmp()
    const blocked = path.join(dir, "blocked")
    writeFileSync(blocked, "not a directory")
    expect(ExitIntent.settle({ kind: "shutdown" }, 0, WATCHED(blocked), [dir])).toBe(0)
    rmSync(dir, { recursive: true, force: true })
  })

  test("write never throws, whatever the path", () => {
    expect(() => ExitIntent.write("\0:/nonsense", { kind: "shutdown" })).not.toThrow()
    expect(ExitIntent.write("\0:/nonsense", { kind: "shutdown" })).toBe(false)
  })

  test("the atomic temp file does not survive a successful write", () => {
    const dir = tmp()
    ExitIntent.write(dir, { kind: "restart" }, [dir])
    expect(existsSync(path.join(dir, "exit-intent.json"))).toBe(true)
    expect(existsSync(path.join(dir, "exit-intent.json.tmp"))).toBe(false)
    rmSync(dir, { recursive: true, force: true })
  })

  test("it creates the state directory if the watchdog has not yet", () => {
    const parent = tmp()
    const dir = path.join(parent, "deep", "state")
    expect(ExitIntent.settle({ kind: "shutdown" }, 0, WATCHED(dir), [parent])).toBe(ExitIntent.EXIT_CODE)
    expect(existsSync(path.join(dir, "exit-intent.json"))).toBe(true)
    rmSync(parent, { recursive: true, force: true })
  })

  test("the serialised form is exactly what the Rust reader parses", () => {
    expect(ExitIntent.serialise({ kind: "shutdown" })).toBe('{"kind":"shutdown"}')
    expect(ExitIntent.serialise({ kind: "restart" })).toBe('{"kind":"restart"}')
    expect(ExitIntent.serialise({ kind: "dormant", wakeAtMs: 5 })).toBe('{"kind":"dormant","wakeAtMs":5}')
  })
})

describe("the reserved code agrees with the reader", () => {
  test("EXIT_CODE equals INTENT_EXIT_CODE in the watchdog", () => {
    const rust = path.join(import.meta.dir, "..", "..", "..", "watchdog", "src", "main.rs")
    const source = readFileSync(rust, "utf8")
    const found = /const INTENT_EXIT_CODE: i32 = (\d+);/.exec(source)
    expect(found, "could not find INTENT_EXIT_CODE in the watchdog source").not.toBeNull()
    expect(Number(found![1])).toBe(ExitIntent.EXIT_CODE)
  })

  test("the env var this side reads is the one the watchdog sets", () => {
    const rust = path.join(import.meta.dir, "..", "..", "..", "watchdog", "src", "main.rs")
    expect(readFileSync(rust, "utf8")).toContain("NOVACLAW_WATCHDOG_STATE")
  })
})

void mkdirSync

describe("childEnv", () => {
  test("removes the watchdog's state directory and nothing else", () => {
    const env = { PATH: "/usr/bin", NOVACLAW_WATCHDOG_STATE: "/tmp/wd", HOME: "/home/nancy" }
    expect(ExitIntent.childEnv(env)).toEqual({ PATH: "/usr/bin", HOME: "/home/nancy" })
  })

  test("an unsupervised environment passes through untouched", () => {
    const env = { PATH: "/usr/bin", HOME: "/home/nancy" }
    expect(ExitIntent.childEnv(env)).toEqual(env)
  })

  test("drops undefined values rather than handing them to a spawn", () => {
    expect(ExitIntent.childEnv({ A: "1", B: undefined })).toEqual({ A: "1" })
  })

  test("a child reading the scrubbed environment sees no watchdog", () => {
    expect(ExitIntent.stateDir(ExitIntent.childEnv({ NOVACLAW_WATCHDOG_STATE: "/tmp/wd" }))).toBeUndefined()
  })
})

describe("the supervisor's spawn is wired to it", () => {
  const serve = () =>
    readFileSync(path.join(import.meta.dir, "cmd", "serve.ts"), "utf8")
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("//") && !line.trimStart().startsWith("*"))
      .join("\n")

  test("serve.ts spawns its child through childEnv, never with a bare process.env", () => {
    const source = serve()
    expect(source, "the spawn moved — this test must be re-pointed, not deleted").toContain("Bun.spawn(cmd, {")
    expect(source).toContain("...ExitIntent.childEnv(process.env),")
    expect(source).not.toContain("env: process.env as Record<string, string>")
  })

  test("and the plain server emits a shutdown intent, which is only safe because of the scrub", () => {
    expect(readFileSync(path.join(import.meta.dir, "cmd", "serve-runtime.ts"), "utf8")).toContain(
      'ExitIntent.settle({ kind: "shutdown" }, 0)',
    )
  })
})
