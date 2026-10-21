import { describe, expect, test } from "bun:test"
import { readFileSync } from "fs"
import path from "path"
import * as osModule from "node:os"
import { Shell } from "@novaclaw/core/shell"
import { WindowsGit } from "@novaclaw/core/windows-git"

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

  test("builds command args per shell family", () => {
    expect(Shell.args("/bin/sh", "echo hi", "/tmp")).toEqual(["-c", "echo hi"])
    expect(Shell.args("/usr/bin/fish", "echo hi", "/tmp")).toEqual(["-c", "echo hi"])
    const zsh = Shell.args("/bin/zsh", "echo hi", "/tmp")
    expect(zsh[0]).toBe("-l")
    expect(zsh[1]).toBe("-c")
    expect(zsh.at(-1)).toBe("/tmp")
    if (process.platform === "win32")
      expect(Shell.args(Shell.agentDefault(), "echo hi", "/tmp")).toEqual(["--noprofile", "--norc", "-c", "echo hi"])
  })

  if (process.platform === "win32") {
    test("host shell preferences cannot override the bundled Windows Bash", async () => {
      await withShell("pwsh.exe", async () => {
        expect(Shell.preferred()).toBe(WindowsGit.bash()!)
      })
    })

    test("the supplied agent shell uses embedded Bash when the distribution is present", () => {
      const bundled = process.env.NOVACLAW_PORTABLE_GIT_PATH
      if (bundled) expect(Shell.agentDefault()).toBe(path.join(bundled, "usr", "bin", "bash.exe"))
    })
  }
})
