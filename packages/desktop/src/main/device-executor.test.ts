import { describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { DeviceCall } from "../preload/types"

const { execute, identity } = await import("./device-executor")

const call = (capability: DeviceCall["capability"], action: string, args: Record<string, unknown>, timeoutMs = 20_000): DeviceCall => ({
  type: "call",
  id: crypto.randomUUID(),
  capability,
  action,
  args,
  timeoutMs,
  agent: "Nova",
})

describe("desktop device executor", () => {
  test("the identity is derived from the box, stable, and stores nothing", () => {
    expect(identity(true, false).key).toBe(identity(true, false).key)
    expect(identity(true, false).key).toMatch(/^desktop:[0-9a-f]{32}$/)
    expect(identity(false, false).capabilities).toEqual([])
  })

  test("🔴 run executes in the device's own shell and reports the exit code", async () => {
    const answer = await execute(call("shell", "run", { command: "echo lent-box" }), new AbortController().signal, true)
    expect(answer.ok).toBe(true)
    expect(answer.output).toContain("lent-box")
    expect(answer.exitCode).toBe(0)
  })

  test("🔴 a command past its time limit is stopped, not left running", async () => {
    const started = Date.now()
    const slow = process.platform === "win32" ? "Start-Sleep -Seconds 30" : "sleep 30"
    const answer = await execute(call("shell", "run", { command: slow }, 1_500), new AbortController().signal, true)
    expect(answer.ok).toBe(false)
    expect(answer.error).toContain("was stopped")
    expect(Date.now() - started).toBeLessThan(15_000)
  })

  test("files: write, list and read round-trip, text and binary", async () => {
    const folder = mkdtempSync(join(tmpdir(), "novaclaw-device-"))
    try {
      const target = join(folder, "nested", "note.txt")
      expect((await execute(call("files", "write", { path: target, content: "hello" }), new AbortController().signal, true)).ok).toBe(true)
      expect(readFileSync(target, "utf8")).toBe("hello")
      const listed = await execute(call("files", "ls", { path: join(folder, "nested") }), new AbortController().signal, true)
      expect(listed.output).toContain("note.txt  5 bytes")
      expect((await execute(call("files", "read", { path: target }), new AbortController().signal, true)).output).toBe("hello")
      const binary = await execute(call("files", "read", { path: target, binary: true }), new AbortController().signal, true)
      expect(Buffer.from(binary.data!, "base64").toString()).toBe("hello")
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })

  test("a client started with --no-device-bridge refuses everything", async () => {
    const answer = await execute(call("shell", "run", { command: "echo no" }), new AbortController().signal, false)
    expect(answer).toEqual({ ok: false, error: "This client was started with --no-device-bridge." })
  })
})
