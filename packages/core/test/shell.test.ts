import { describe, expect, test } from "bun:test"
import { readFileSync } from "fs"
import path from "path"
import * as osModule from "node:os"
import { Shell } from "@novaclaw/core/shell"
import { HostExec } from "@novaclaw/core/host-exec"

const withShell = async (shell: string | undefined, fn: () => void | Promise<void>) => {
  const prev = process.env.SHELL
  if (shell === undefined) delete process.env.SHELL
  else process.env.SHELL = shell
  Shell.preferred.reset()
  try {
    await fn()
  } finally {
    if (prev === undefined) delete process.env.SHELL
    else process.env.SHELL = prev
    Shell.preferred.reset()
  }
}

describe("shell", () => {
  test("normalizes shell names", () => {
    expect(Shell.name("/bin/bash")).toBe("bash")
    if (process.platform === "win32") {
      expect(Shell.name("C:/tools/NU.EXE")).toBe("nu")
      expect(Shell.name("C:/tools/PWSH.EXE")).toBe("pwsh")
    }
  })

  test("detects login shells", () => {
    expect(Shell.login("/bin/bash")).toBe(process.platform !== "win32")
    expect(Shell.login("C:/tools/pwsh.exe")).toBe(false)
  })

  test("agentPlatform reports the host, so a failed shell probe cannot flip it", () => {
    Shell.agentPlatform.reset()
    const platform = Shell.agentPlatform()
    expect(platform).toEqual({ os: osModule.type(), kernelRelease: osModule.release(), arch: osModule.arch() })
    for (const [field, value] of Object.entries(platform))
      expect(value.length, `${field} must not be empty`).toBeGreaterThan(0)
    expect(Shell.agentPlatform()).toBe(platform)
  })

  test("the shell layer never asks a shell what platform it is", () => {
    const source = readFileSync(new URL("../src/shell.ts", import.meta.url), "utf8")
    expect(source).not.toContain("uname")
    expect(source).not.toContain("spawnSync")
  })

  test("detects posix shells", () => {
    expect(Shell.posix("/bin/bash")).toBe(true)
    expect(Shell.posix("/bin/fish")).toBe(false)
    expect(Shell.posix("C:/tools/pwsh.exe")).toBe(false)
  })

  test("falls back when the environment shell cannot be resolved", async () => {
    await withShell(undefined, async () => {
      const preferred = Shell.preferred()
      await withShell("novaclaw-missing-shell", () => expect(Shell.preferred()).toBe(preferred))
    })
  })

  test("🔴 no harness text calls the shell Git Bash or teaches /c/ as a drive", async () => {
    const lies: string[] = []
    const src = path.join(import.meta.dir, "..", "src")
    for await (const file of new Bun.Glob("**/*.{ts,txt,md}").scan(src)) {
      if (file.endsWith(".test.ts")) continue
      const text = readFileSync(path.join(src, file), "utf8")
      for (const pattern of [/Git Bash/, /drive is `\/c\//, /PATH="\$PATH:\/c\//, /\/c\/\.\.\. to this bash/])
        if (pattern.test(text)) lies.push(`${file}: ${pattern}`)
    }
    expect(lies).toEqual([])
  })

  test("🔴 a /c/ drive path on Windows gets told what it really means, and ordinary paths are left alone", () => {
    const kit = "C:/kit/bin/sh.exe"
    const note = (command: string) => Shell.driveMisread(command, kit, "win32")
    expect(note("cd /c/Users/nangl/d/code/elara && ls")).toContain("Write drive paths as C:/...")
    expect(note('gcc "/d/src/a.c"')).toContain("drive D:")
    expect(note("SCRATCH=/c/Users/x")).toContain("not MSYS")
    for (const fine of ["cd C:/Users/nangl", "ls /tmp/x /usr/bin", "sed 's/a/b/' f", "curl https://a/b/c", "ls C:/c/x"])
      expect(note(fine)).toBeUndefined()
    expect(Shell.driveMisread("cd /c/Users", "/bin/bash", "linux")).toBeUndefined()
  })

  test("builds command args per shell family", () => {
    expect(Shell.args("/bin/sh", "echo hi", "/tmp")).toEqual(["-c", "echo hi"])
    expect(Shell.args("/usr/bin/fish", "echo hi", "/tmp")).toEqual(["-c", "echo hi"])
    const zsh = Shell.args("/bin/zsh", "echo hi", "/tmp")
    expect(zsh[0]).toBe("-l")
    expect(zsh[1]).toBe("-c")
    expect(zsh.at(-1)).toBe("/tmp")
    if (process.platform === "win32") expect(Shell.args(Shell.agentDefault(), "echo hi", "/tmp")).toEqual(["-c", "echo hi"])
  })

  if (process.platform === "win32") {
    test("host shell preferences cannot override the shipped w64devkit shell", async () => {
      await withShell("pwsh.exe", async () => {
        expect(Shell.preferred()).toBe(Shell.w64devkitShell()!)
      })
    })

    test("🔴 agents and terminals run w64devkit's shell, never Git's MSYS bash, and its pipelines fail when a stage fails", () => {
      expect(Shell.agentDefault()).toBe(Shell.w64devkitShell()!)
      expect(Shell.agentDefault().toLowerCase()).not.toContain("portable-git")
      expect(Shell.pipefail(Shell.agentDefault())).toBe(true)
      expect(HostExec.shellProgram(Shell.agentDefault(), "true")).toStartWith("set -o pipefail\n")
    })
  }
})
