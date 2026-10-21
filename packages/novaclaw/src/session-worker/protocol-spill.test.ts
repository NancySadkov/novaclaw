import { describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { SessionWorkerFraming } from "./protocol-framing"
import { write } from "./protocol-write"


const inSpillDir = async (body: () => Promise<void>) => {
  const previous = process.env.NOVACLAW_PROTO_SPILL_DIR
  const dir = mkdtempSync(join(tmpdir(), "novaclaw-spill-"))
  process.env.NOVACLAW_PROTO_SPILL_DIR = dir
  try {
    await body()
  } finally {
    if (previous === undefined) delete process.env.NOVACLAW_PROTO_SPILL_DIR
    else process.env.NOVACLAW_PROTO_SPILL_DIR = previous
    rmSync(dir, { recursive: true, force: true })
  }
}

const sent = async (line: string) => {
  const chunks: string[] = []
  const out = { write: (chunk: string, callback?: (error?: Error | null) => void) => {
    chunks.push(chunk)
    callback?.()
    return true
  } }
  await write({ ...out, on: () => undefined } as never, line, () => undefined)
  return chunks.join("")
}

const read = async (wire: string) => {
  const out: string[] = []
  for await (const line of SessionWorkerFraming.lines(
    { [Symbol.asyncIterator]: async function* () { yield wire } } as never,
  ))
    out.push(line)
  return out
}

describe("a payload crosses the wire as a file, and the reader puts it back exactly", () => {
  test("🔴 what crosses the pipe is a reference, and the message reassembles", async () => {
    await inSpillDir(async () => {
      const logical = JSON.stringify({ type: "publish-event", payload: "x".repeat(SessionWorkerFraming.SPILL_BYTES * 3) })
      const encoded = SessionWorkerFraming.encode(logical)
      expect(encoded.length).toBeGreaterThan(SessionWorkerFraming.SPILL_BYTES)

      const wire = await sent(encoded)
      expect(wire.length).toBeLessThan(4096)
      expect(wire.startsWith(SessionWorkerFraming.SPILL_PREFIX)).toBe(true)
      expect(await read(wire)).toEqual([logical])
    })
  })

  test("a message below the threshold is untouched — the spill is invisible", async () => {
    await inSpillDir(async () => {
      const logical = JSON.stringify({ type: "heartbeat", at: 1 })
      const encoded = SessionWorkerFraming.encode(logical)
      const wire = await sent(encoded)
      expect(wire).toBe(encoded)
      expect(await read(wire)).toEqual([logical])
    })
  })

  test("a message large enough to be CHUNKED as well reassembles through the spill", async () => {
    await inSpillDir(async () => {
      const logical = JSON.stringify({
        type: "publish-event",
        payload: "y".repeat(SessionWorkerFraming.MAX_FRAME_BYTES * 2),
      })
      const encoded = SessionWorkerFraming.encode(logical)
      expect(encoded.length).toBeGreaterThan(SessionWorkerFraming.MAX_FRAME_BYTES)
      const wire = await sent(encoded)
      expect(wire.startsWith(SessionWorkerFraming.SPILL_PREFIX)).toBe(true)
      expect(await read(wire)).toEqual([logical])
    })
  })
})
