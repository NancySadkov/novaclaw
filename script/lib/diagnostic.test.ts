import { spawn } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import { join } from "node:path"

import { describe, expect, it } from "bun:test"

import { writeDiagnostic } from "./diagnostic"

const CHILD = [
  `const { writeDiagnostic } = await import(process.argv[2])`,
  `const lines = Number(process.argv[3])`,
  `let text = ""`,
  `for (let i = 0; i < lines; i++) text += "line " + String(i).padStart(6, "0") + " " + "z".repeat(180) + "\\n"`,
  `if (process.argv[4] === "sync") writeDiagnostic(text)`,
  `else process.stderr.write(text)`,
  `process.exit(2)`,
].join("\n")

const MODULE_URL = new URL("./diagnostic.ts", import.meta.url).href
const LINE_BYTES = "line 000000 ".length + 180 + 1

const run = (lines: number, how: "sync" | "stream") =>
  new Promise<{ code: number | null; bytes: number }>((resolve) => {
    const dir = mkdtempSync(join(os.tmpdir(), "novaclaw-diag-"))
    const script = join(dir, "child.ts")
    writeFileSync(script, CHILD, "utf8")
    const child = spawn(process.execPath, [script, MODULE_URL, String(lines), how], {
      stdio: ["ignore", "ignore", "pipe"],
    })
    let bytes = 0
    child.stderr.on("data", (chunk: Buffer) => {
      bytes += chunk.length
    })
    child.on("close", (code) => {
      rmSync(dir, { recursive: true, force: true })
      resolve({ code, bytes })
    })
  })

describe("writeDiagnostic", () => {
  it("🔴 delivers every byte although the process exits in the next statement", async () => {
    const { code, bytes } = await run(2_000, "sync")
    expect(code).toBe(2)
    expect(bytes).toBe(2_000 * LINE_BYTES)
  }, 30_000)

  it("the buffered stream is the COMPARISON arm, not a second assertion", async () => {
    const { code, bytes } = await run(2_000, "stream")
    expect(code).toBe(2)
    expect(bytes).toBe(2_000 * LINE_BYTES)
  }, 30_000)

  it("8 MB is not short-written — the partial-write cursor, exercised", async () => {
    const lines = Math.ceil((8 * 1024 * 1024) / LINE_BYTES)
    const { bytes } = await run(lines, "sync")
    expect(bytes).toBe(lines * LINE_BYTES)
  }, 60_000)

  it("never throws — it is the last thing a refusal does", () => {
    expect(() => writeDiagnostic("")).not.toThrow()
  })
})
