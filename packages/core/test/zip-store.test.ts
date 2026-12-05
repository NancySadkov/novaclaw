import { describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { createReadStream } from "node:fs"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { ZipStore } from "../src/util/zip-store"

const scratch = () => fs.mkdtemp(path.join(os.tmpdir(), "zip-store-"))

async function* pieces(total: number, size: number) {
  for (let at = 0; at < total; at += size) yield new Uint8Array(Math.min(size, total - at)).map((_, index) => (at + index) % 251)
}

const collect = async (file: string, range: { start: number; end: number }) => {
  const parts: Buffer[] = []
  if (range.end > range.start) for await (const chunk of createReadStream(file, { start: range.start, end: range.end - 1 })) parts.push(chunk as Buffer)
  return Buffer.concat(parts)
}

describe("ZipStore", () => {
  test("streams an entry into the file and back out unchanged, next to whole-bytes entries", async () => {
    const folder = await scratch()
    const file = path.join(folder, "out.zip")
    const manifest = new TextEncoder().encode('{"format":"test"}')
    const count = await ZipStore.write(file, [
      { name: "manifest.json", bytes: manifest },
      { name: "big.bin", chunks: pieces(300_000, 7_001) },
      { name: "empty.txt", bytes: new Uint8Array() },
    ])
    expect(count).toBe(3)
    const listed = await ZipStore.entries(file)
    expect(listed.map((entry) => [entry.name, entry.size])).toEqual([
      ["manifest.json", manifest.length],
      ["big.bin", 300_000],
      ["empty.txt", 0],
    ])
    expect(new TextDecoder().decode(await ZipStore.read(file, listed[0]!, 1_000))).toBe('{"format":"test"}')
    const big = await collect(file, await ZipStore.storedRange(file, listed[1]!))
    expect(big.length).toBe(300_000)
    expect(big.every((value, index) => value === index % 251)).toBe(true)
    expect(await collect(file, await ZipStore.storedRange(file, listed[2]!))).toHaveLength(0)
    await fs.rm(folder, { recursive: true, force: true })
  })

  test("writes a zip another tool accepts, with the checksums it verifies", async () => {
    const folder = await scratch()
    const file = path.join(folder, "check.zip")
    await ZipStore.write(file, [
      { name: "a.txt", bytes: new TextEncoder().encode("alpha") },
      { name: "b.bin", chunks: pieces(65_537, 1_000) },
    ])
    const tested = execFileSync("python", ["-c", "import sys, zipfile; z = zipfile.ZipFile(sys.argv[1]); print(z.testzip(), sorted(i.file_size for i in z.infolist()))", file], {
      encoding: "utf8",
    })
    expect(tested.trim()).toBe("None [5, 65537]")
    await fs.rm(folder, { recursive: true, force: true })
  })
})
