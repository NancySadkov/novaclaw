import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"

const ROOT = path.resolve(import.meta.dir, "..", "..", "..", "..")
const NO_EXEC = ["packages/core/src/computer", "packages/core/src/tool/computer.ts"]
const DESKTOP = "packages/core/src/desktop"
const DESKTOP_HOSTS = ["packages/core/src/desktop/windows-host.ts", "packages/core/src/desktop/x11-host.ts"]

const RAW_EXEC = /\b(spawnSync|spawn|execSync|execFile|Bun\.spawn|child_process)\b/
const SHELL_FORM = /\bshell\s*:\s*true\b|(?<![.\w])execSync\s*\(|(?<![.\w])exec\s*\(|["'](?:-c|-Command|\/c)["']/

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

describe("Computer Use reaches the screen only through the Desktop hosts, never through a shell", () => {
  const computer = NO_EXEC.flatMap(sources)
  const desktop = sources(DESKTOP)

  test("the sweep found the files", () => {
    expect(computer.map((f) => f.file)).toContain("packages/core/src/tool/computer.ts")
    expect(desktop.map((f) => f.file)).toEqual(expect.arrayContaining(DESKTOP_HOSTS))
  })

  test("🔴 nothing in the computer path starts a process itself", () => {
    expect(
      computer
        .filter((f) => RAW_EXEC.test(code(f.text)))
        .map((f) => `${f.file} starts a process directly. Screen actions go through Desktop, which owns the host programs.`),
    ).toEqual([])
  })

  test("🔴 the named desktop hosts are the only process starters in Desktop, and every one is still needed", () => {
    expect(desktop.filter((f) => RAW_EXEC.test(code(f.text))).map((f) => f.file).sort()).toEqual([...DESKTOP_HOSTS].sort())
  })

  test("🔴 a desktop host runs a fixed program with an argument list, never a shell that could read screen text", () => {
    expect(desktop.filter((f) => SHELL_FORM.test(code(f.text))).map((f) => f.file)).toEqual([])
  })

  test("the tool does reach the screen through Desktop (the positive half)", () => {
    const tool = computer.find((f) => f.file === "packages/core/src/tool/computer.ts")?.text ?? ""
    expect(tool).toContain('from "../desktop/desktop"')
  })

  test("the guards bite (negative controls)", () => {
    expect(RAW_EXEC.test(code('const r = spawnSync("xdotool", args)'))).toBe(true)
    expect(RAW_EXEC.test(code('await Bun.spawn(["scrot", "-o", path])'))).toBe(true)
    expect(RAW_EXEC.test(code("// the probe used spawnSync; the shipped path must not"))).toBe(false)
    expect(SHELL_FORM.test(code('spawn("powershell.exe", ["-Command", text])'))).toBe(true)
    expect(SHELL_FORM.test(code('execFile("sh", ["-c", line])'))).toBe(true)
    expect(SHELL_FORM.test(code('spawn(file, args, { shell: true })'))).toBe(true)
    expect(SHELL_FORM.test(code('run("xdotool", ["type", "--", spec.text])'))).toBe(false)
    expect(SHELL_FORM.test(code("const pid = /PID = (\d+)/.exec(text)"))).toBe(false)
    expect(SHELL_FORM.test(code("exec(line)"))).toBe(true)
  })
})
