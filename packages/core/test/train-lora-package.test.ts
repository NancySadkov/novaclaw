import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { LoraPackage } from "../src/train/lora-package"
import { ADAPTER_NAME } from "../src/train/service"
import { ZipStore } from "../src/util/zip-store"

const scratch = () => fs.mkdtemp(path.join(os.tmpdir(), "lora-package-"))

async function* archiveBytes(total: number) {
  for (let at = 0; at < total; at += 4096) yield new Uint8Array(Math.min(4096, total - at)).fill(at % 256)
}

const gather = async (chunks: AsyncIterable<Uint8Array>) => {
  const parts: Uint8Array[] = []
  for await (const chunk of chunks) parts.push(chunk)
  return Buffer.concat(parts)
}

describe("LoraPackage", () => {
  test("a written package opens with its manifest, training set and adapter archive intact", async () => {
    const folder = await scratch()
    const dataset = path.join(folder, "tr_x.jsonl")
    await fs.writeFile(dataset, '{"messages":[]}\n')
    const file = path.join(folder, `elara${LoraPackage.EXTENSION}`)
    const manifest = LoraPackage.manifestOf({
      adapter: "elara-20261202-0635-jay34",
      model: "192.168.1.105:8010/qwen3.8-27b-heretic",
      trainedBy: "Elara",
      now: 1_000,
      run: { id: "tr_x", agent: "a", model: "m", kind: "nightly", state: "succeeded", log: "", materials: [], cancelRequested: false, attempt: 1, started: 500, finished: 900, epochs: 2, loss: 0.37, validationLoss: 1.24, examples: 343, dataset },
    })
    await LoraPackage.write({ file, manifest, dataset, archive: archiveBytes(50_000) })
    const opened = await LoraPackage.open(file)
    if (!opened.ok) throw new Error(opened.error)
    expect(opened.manifest).toEqual({
      format: LoraPackage.FORMAT,
      adapter: "elara-20261202-0635-jay34",
      model: "192.168.1.105:8010/qwen3.8-27b-heretic",
      trained: 900,
      exported: 1_000,
      trainedBy: "Elara",
      epochs: 2,
      loss: 0.37,
      validationLoss: 1.24,
      examples: 343,
      dataset: "tr_x.jsonl",
    })
    expect((await gather(opened.archive())).length).toBe(50_000)
    expect((await gather(opened.dataset!())).toString("utf8")).toBe('{"messages":[]}\n')
    await fs.rm(folder, { recursive: true, force: true })
  })

  test("a package without a training set still opens, with no dataset", async () => {
    const folder = await scratch()
    const file = path.join(folder, "bare.zip")
    await LoraPackage.write({ file, manifest: LoraPackage.manifestOf({ adapter: "a1", model: "p/m", now: 1 }), archive: archiveBytes(10) })
    const opened = await LoraPackage.open(file)
    expect(opened.ok && opened.dataset === undefined).toBe(true)
    await fs.rm(folder, { recursive: true, force: true })
  })

  test("refuses a zip that is not a LoRA package, and a manifest of another format", async () => {
    const folder = await scratch()
    const other = path.join(folder, "other.zip")
    await ZipStore.write(other, [{ name: "readme.txt", bytes: new TextEncoder().encode("hi") }])
    const notPackage = await LoraPackage.open(other)
    expect(notPackage.ok ? "" : notPackage.error).toContain("not a NovaClaw LoRA package")
    const wrong = path.join(folder, "wrong.zip")
    await ZipStore.write(wrong, [
      { name: LoraPackage.MANIFEST_FILE, bytes: new TextEncoder().encode('{"format":"someone.else/2","adapter":"a","model":"p/m"}') },
      { name: LoraPackage.ARCHIVE_FILE, bytes: new Uint8Array(1) },
    ])
    const refused = await LoraPackage.open(wrong)
    expect(refused.ok ? "" : refused.error).toContain("someone.else/2")
    const garbage = path.join(folder, "garbage.zip")
    await fs.writeFile(garbage, "not a zip at all")
    expect((await LoraPackage.open(garbage)).ok).toBe(false)
    await fs.rm(folder, { recursive: true, force: true })
  })

  test("a loaded adapter's name is a valid adapter name and ends in -loaded", () => {
    const name = LoraPackage.loadedName("elara-test", new Date(2026, 11, 2, 7, 5).getTime(), () => 0.123456)
    expect(name).toMatch(/^elara-test-20261202-0705-[a-z0-9]{4}-loaded$/)
    expect(ADAPTER_NAME.test(name)).toBe(true)
  })
})
