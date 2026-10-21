import { describe, expect, test } from "bun:test"
import { spawn } from "node:child_process"

import { awaitChildExit, STDIO_DRAIN_GRACE_MS } from "./child-exit"

const GRANDCHILD_SLEEP_MS = 5_000

describe("awaiting a child that leaks a grandchild", () => {
  test("🔴 a grandchild holding the pipes must not hang the wait — it hung the gate for 36 minutes", async () => {
    const child = spawn(
      process.execPath,
      [
        "-e",
        `require('child_process').spawn(process.execPath,['-e','await Bun.sleep(${GRANDCHILD_SLEEP_MS})'],` +
          "{detached:true,stdio:['ignore',1,2]}).unref(); process.exit(7)",
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    )
    child.stdout?.resume()
    child.stderr?.resume()
    const started = Date.now()
    const outcome = await awaitChildExit(child, 500)
    const elapsed = Date.now() - started

    expect(elapsed).toBeLessThan(20_000)
    expect(outcome.drained).toBe(false)
  }, 30_000)

  test("an ordinary child still settles on `close`, complete and fast", async () => {
    const child = spawn(process.execPath, ["-e", "console.log('hi'); process.exit(3)"], {
      stdio: ["ignore", "pipe", "pipe"],
    })
    let out = ""
    child.stdout?.on("data", (c: Buffer) => (out += c.toString()))
    const started = Date.now()
    const outcome = await awaitChildExit(child)
    expect(Date.now() - started).toBeLessThan(STDIO_DRAIN_GRACE_MS)
    expect(outcome).toEqual({ status: 3, drained: true })
    expect(out).toContain("hi")
  }, 30_000)

  test("🔴 a command that does not exist settles too, rather than waiting for a `close` that never comes", () => {
    const child = spawn("this-command-does-not-exist-novaclaw", [], { stdio: ["ignore", "pipe", "pipe"] })
    return awaitChildExit(child).then((outcome) => {
      expect(outcome.status).toBeNull()
      expect(outcome.errno).toBeTruthy()
    })
  }, 30_000)
})
