import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { SessionSchema } from "@novaclaw/core/session/schema"
import { scratchDirectory, workingDirectory } from "../../src/session-worker/scratch-folder"

const sessionID = (suffix: string) => SessionSchema.ID.make(`ses_${suffix.padEnd(24, "0")}`)

describe("workingDirectory", () => {
  test("returns the session's own folder unchanged when it is there", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "novaclaw-scratch-ok-"))
    try {
      expect(String(workingDirectory(sessionID("keep"), directory))).toBe(directory)
    } finally {
      fs.rmSync(directory, { recursive: true, force: true })
    }
  })

  test("🔴 substitutes a real, writable scratch folder when the session's folder is gone", () => {
    const id = sessionID("gone")
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "novaclaw-scratch-gone-"))
    fs.rmSync(directory, { recursive: true, force: true })
    fs.rmSync(scratchDirectory(id), { recursive: true, force: true })

    const resolved = String(workingDirectory(id, directory))
    expect(resolved).not.toBe(directory)
    expect(fs.existsSync(resolved)).toBe(true)
    fs.writeFileSync(path.join(resolved, "probe.txt"), "ok")
    expect(fs.readFileSync(path.join(resolved, "probe.txt"), "utf8")).toBe("ok")
  })

  test("🔴 the same session returns to the SAME scratch folder, keeping what it wrote", () => {
    const id = sessionID("stable")
    fs.rmSync(scratchDirectory(id), { recursive: true, force: true })

    const first = String(workingDirectory(id, path.join(os.tmpdir(), "novaclaw-absent-first")))
    fs.writeFileSync(path.join(first, "notes.md"), "work in progress")
    const second = String(workingDirectory(id, path.join(os.tmpdir(), "novaclaw-absent-second")))

    expect(second).toBe(first)
    expect(fs.readFileSync(path.join(second, "notes.md"), "utf8")).toBe("work in progress")
  })

  test("different sessions do not share a scratch folder", () => {
    expect(scratchDirectory(sessionID("aaa"))).not.toBe(scratchDirectory(sessionID("bbb")))
  })
})
