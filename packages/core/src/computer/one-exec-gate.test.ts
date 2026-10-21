import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"


const ROOT = path.resolve(import.meta.dir, "..", "..", "..", "..")
const GUARDED = ["packages/core/src/computer", "packages/core/src/tool/computer.ts"]

const RAW_EXEC = /\b(spawnSync|spawn|execSync|execFile|Bun\.spawn|child_process)\b/

const sources = (relative: string): ReadonlyArray<{ file: string; text: string }> => {
  const full = path.join(ROOT, relative)
  if (!fs.existsSync(full)) return []
  if (fs.statSync(full).isFile()) return [{ file: relative, text: fs.readFileSync(full, "utf8") }]
  return fs
    .readdirSync(full, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".ts") && !entry.name.includes(".test."))
    .map((entry) => ({
      file: `${relative}/${entry.name}`,
      text: fs.readFileSync(path.join(full, entry.name), "utf8"),
    }))
}

const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "")

describe("Computer Use execs only through HostExec (ruling 6)", () => {
  const files = GUARDED.flatMap(sources)

  test("the sweep found the files", () => {
    expect(files.length).toBeGreaterThan(2)
    expect(files.map((f) => f.file)).toContain("packages/core/src/tool/computer.ts")
  })

  test("🔴 nothing in the computer path starts a process itself", () => {
    expect(
      files
        .filter((f) => RAW_EXEC.test(code(f.text)))
        .map(
          (f) =>
            `${f.file} starts a process directly. Computer actions must be handed to HostExec.plan as ` +
            `an argv shape — a second exec call site is the duplication ruling 6 exists to prevent, and ` +
            `it is how model-authored text from an untrusted screen reaches a shell.`,
        ),
    ).toEqual([])
  })

  test("the tool does reach the gate (the positive half)", () => {
    const tool = files.find((f) => f.file === "packages/core/src/tool/computer.ts")?.text ?? ""
    expect(tool).toContain("HostExec.plan")
    expect(tool).toContain('kind: "argv"')
  })

  test("the guard bites (negative control)", () => {
    expect(RAW_EXEC.test(code('const r = spawnSync("xdotool", args)'))).toBe(true)
    expect(RAW_EXEC.test(code('await Bun.spawn(["scrot", "-o", path])'))).toBe(true)
    expect(RAW_EXEC.test(code("// the probe used spawnSync; the shipped path must not"))).toBe(false)
    expect(RAW_EXEC.test(code('HostExec.plan({ shape: { kind: "argv", argv } })'))).toBe(false)
    expect(RAW_EXEC.test(code('HostExec.plan({ shape: { kind: "argv", argv: ["docker", "exec", id] } })'))).toBe(false)
  })
})
