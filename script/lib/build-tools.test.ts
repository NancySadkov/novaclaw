import { describe, expect, test } from "bun:test"
import path from "node:path"
import {
  candidateDirs,
  resolveSevenZipArchiver,
  resolveTool,
  shippedW64devkitBin,
  ToolNotFoundError,
  type Runner,
} from "./build-tools"

const REPO = "C:\\repo"
const ENV = { SystemRoot: "C:\\Windows", W64DEVKIT_HOME: "C:\\kit" } as NodeJS.ProcessEnv

describe("candidate order", () => {
  test("🔴 the SHIPPED w64devkit is first and Windows is last", () => {
    const dirs = candidateDirs(REPO, ENV)
    expect(dirs[0]).toBe(shippedW64devkitBin(REPO))
    expect(dirs[1]).toBe(path.join("C:\\kit", "bin"))
    expect(dirs.at(-1)).toBe(path.join("C:\\Windows", "System32"))
  })

  test("🔴 PATH is never a candidate", () => {
    const dirs = candidateDirs(REPO, { ...ENV, PATH: "C:\\soft\\Git\\usr\\bin" } as NodeJS.ProcessEnv)
    expect(dirs.some((dir) => dir.includes("Git"))).toBe(false)
  })

  test("a machine with no SystemRoot and no local kit still offers the shipped one", () => {
    expect(candidateDirs(REPO, {} as NodeJS.ProcessEnv)).toEqual([
      shippedW64devkitBin(REPO),
      "C:\\soft\\w64devkit\\bin",
    ])
  })
})

describe("resolution is by PROBE, not by assumption", () => {
  const busybox: Runner = () => ({ status: 0, output: "tar (busybox) 1.38.0" })
  const bsdtar: Runner = () => ({ status: 0, output: "bsdtar 3.7.2 - libarchive 3.7.2" })

  test("🔴 a present-but-WRONG binary is rejected, not used", () => {
    const resolved = resolveTool({
      name: "tar.exe",
      repoRoot: REPO,
      env: ENV,
      probe: { args: ["--version"], expect: /bsdtar|libarchive/i },
      exists: () => true,
      run: (file) => (file.includes("Windows") ? bsdtar(file, []) : busybox(file, [])),
    })
    expect(resolved.path).toBe(path.join("C:\\Windows", "System32", "tar.exe"))
    expect(resolved.considered[0]!.ok).toBe(false)
    expect(resolved.considered[0]!.why).toContain("did not match")
  })

  test("the preferred candidate wins when it CAN do the job", () => {
    const resolved = resolveTool({
      name: "gzip.exe",
      repoRoot: REPO,
      env: ENV,
      probe: { args: ["--version"] },
      exists: (file) => file.startsWith(shippedW64devkitBin(REPO)),
      run: () => ({ status: 0, output: "gzip 1.13" }),
    })
    expect(resolved.path).toBe(path.join(shippedW64devkitBin(REPO), "gzip.exe"))
  })

  test("a non-zero probe exit is a rejection", () => {
    expect(() =>
      resolveTool({
        name: "tar.exe",
        repoRoot: REPO,
        env: ENV,
        probe: { args: ["--version"] },
        exists: () => true,
        run: () => ({ status: 1, output: "" }),
      }),
    ).toThrow(ToolNotFoundError)
  })

  test("a probe that THROWS is a rejection, not a crash", () => {
    expect(() =>
      resolveTool({
        name: "tar.exe",
        repoRoot: REPO,
        env: ENV,
        probe: { args: ["--version"] },
        exists: () => true,
        run: () => {
          throw new Error("EACCES")
        },
      }),
    ).toThrow(/probe threw/)
  })

  test("⚠️ the failure NAMES every candidate and why each was refused", () => {
    try {
      resolveTool({
        name: "tar.exe",
        repoRoot: REPO,
        env: ENV,
        probe: { args: ["--version"], expect: /bsdtar/ },
        exists: (file) => !file.includes("kit"),
        run: () => ({ status: 0, output: "tar (busybox)" }),
      })
      throw new Error("expected a throw")
    } catch (error) {
      const message = String(error)
      expect(message).toContain(shippedW64devkitBin(REPO))
      expect(message).toContain("C:\\Windows")
      expect(message).toContain("not present")
      expect(message).toContain("PATH is deliberately not searched")
    }
  })
})

describe("the 7z archiver, on THIS machine", () => {
  test("resolves to a real libarchive tar by absolute path", () => {
    if (process.platform !== "win32") return
    const repoRoot = path.resolve(import.meta.dir, "..", "..")
    const resolved = resolveSevenZipArchiver(repoRoot)
    expect(path.isAbsolute(resolved.path)).toBe(true)
    expect(resolved.considered.find((item) => item.ok)?.path).toBe(resolved.path)
  })

  test("⚠️ the shipped w64devkit tar is busybox, and is EXPECTED to fail this probe", () => {
    if (process.platform !== "win32") return
    const repoRoot = path.resolve(import.meta.dir, "..", "..")
    const resolved = resolveSevenZipArchiver(repoRoot)
    const shipped = resolved.considered.find((item) => item.path.startsWith(shippedW64devkitBin(repoRoot)))
    if (!shipped) return
    expect(shipped.ok).toBe(false)
  })
})
