import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { deflateRawSync } from "node:zlib"
import { EmotionFaces } from "../src/agent/emotion-faces"
import type { NovaGarbClient } from "../src/novagarb/client"
import { ZipStore } from "../src/util/zip-store"

const png = (...tail: number[]) => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...tail])
const PNG = png(1, 2, 3)
const jpeg = (...tail: number[]) => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...tail])
const webp = (...tail: number[]) => new Uint8Array([0x52, 0x49, 0x46, 0x46, 9, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, ...tail])
const asPng = (bytes: Uint8Array) => ({ bytes, mime: "image/png" })

const scratch = () => fs.mkdtemp(path.join(os.tmpdir(), "novaclaw-emotion-faces-"))

const deflatedZip = (items: readonly { name: string; bytes: Uint8Array }[]): Uint8Array => {
  const locals: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const item of items) {
    const name = Buffer.from(item.name, "utf8")
    const packed = deflateRawSync(item.bytes)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(8, 8)
    local.writeUInt32LE(ZipStore.crc32(item.bytes), 14)
    local.writeUInt32LE(packed.length, 18)
    local.writeUInt32LE(item.bytes.length, 22)
    local.writeUInt16LE(name.length, 26)
    const record = Buffer.alloc(46)
    record.writeUInt32LE(0x02014b50, 0)
    record.writeUInt16LE(8, 10)
    record.writeUInt32LE(ZipStore.crc32(item.bytes), 16)
    record.writeUInt32LE(packed.length, 20)
    record.writeUInt32LE(item.bytes.length, 24)
    record.writeUInt16LE(name.length, 28)
    record.writeUInt32LE(offset, 42)
    locals.push(local, name, packed)
    central.push(record, name)
    offset += 30 + name.length + packed.length
  }
  const directory = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(items.length, 8)
  end.writeUInt16LE(items.length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  return new Uint8Array(Buffer.concat([...locals, directory, end]))
}

const settled = async (data: string, agentID: string) => {
  for (let attempt = 0; attempt < 200; attempt++) {
    const status = await EmotionFaces.statusIn(data, agentID)
    if (!status.running) return status
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error("the run never settled")
}

const studio = (files: readonly string[], outcome: "done" | "failed" = "done") => {
  const asked: { uploads: string[]; jobs: unknown[]; client: string[] } = { uploads: [], jobs: [], client: [] }
  let polls = 0
  const job = (status: NovaGarbClient.JobStatus): NovaGarbClient.Job => ({
    id: 7,
    kind: "emotions",
    title: "Emotions",
    status,
    progress: { done: polls, total: files.length },
    ...(status === "failed" ? { error: "the expression LoRA is not on the server" } : {}),
    files: status === "done" ? files.map((name, index) => ({ index, name, type: "image", mime: "image/png", size: PNG.length, path: name })) : [],
  })
  const client = {
    upload: async (name: string) => {
      asked.uploads.push(name)
      return `/uploads/${name}`
    },
    submit: async (jobs: readonly unknown[], who: string) => {
      asked.jobs.push(...jobs)
      asked.client.push(who)
      return [job("queued")]
    },
    job: async () => ({ job: job(++polls < 2 ? "running" : outcome), seen: String(polls) }),
    file: async (_id: number, index: number) => (files[index] === "sad.jpg" ? new Uint8Array([1, 2, 3]) : jpeg(index)),
  } as unknown as NovaGarbClient.Client
  return { client, asked }
}

describe("an agent's emotion set is one zip, and a picture is read out of it when asked for", () => {
  test("🔴 a set is one file per agent, holding only real states and real PNGs", async () => {
    const data = await scratch()
    const kept = await EmotionFaces.writeSetIn(data, "elara", [
      { state: "happy", bytes: png(1) },
      { state: "enraged", bytes: png(2) },
      { state: "../escape", bytes: PNG },
      { state: "sad", bytes: new Uint8Array([1, 2, 3]) },
      { state: "happy", bytes: png(9) },
    ])
    expect(kept).toEqual(["happy", "enraged"])
    const stored = (await fs.readdir(path.join(data, "agent-avatars"))).filter((name) => name.includes("emotions"))
    expect(stored).toEqual([path.basename(EmotionFaces.setPathIn(data, "elara"))])
    expect(stored[0]!.endsWith("-emotions.zip")).toBe(true)
    expect(await EmotionFaces.listIn(data, "elara")).toEqual(["happy", "enraged"])
    expect(await EmotionFaces.listIn(data, "nova")).toEqual([])
    expect(await EmotionFaces.readIn(data, "elara", "happy")).toMatchObject(asPng(png(1)))
    expect(await EmotionFaces.readIn(data, "elara", "enraged")).toMatchObject(asPng(png(2)))
    expect(await EmotionFaces.readIn(data, "elara", "sad")).toBeUndefined()
    expect(await EmotionFaces.readIn(data, "elara", "../../etc/passwd")).toBeUndefined()
  })

  test("🔴 a set someone made or retouched is taken by the names of its pictures, whatever else the zip holds", async () => {
    const data = await scratch()
    const zip = deflatedZip([
      { name: "my set/Happy.PNG", bytes: png(1) },
      { name: "my set/Eye Roll.png", bytes: png(2) },
      { name: "my set/blue-steel.png", bytes: png(3) },
      { name: "my set/emotions.json", bytes: new TextEncoder().encode("{}") },
      { name: "my set/holiday.png", bytes: png(4) },
      { name: "my set/sad.png", bytes: new TextEncoder().encode("not a picture") },
      { name: "__MACOSX/happy.png", bytes: png(5) },
    ])
    expect(await EmotionFaces.importBytesIn(data, "elara", zip)).toEqual(["happy", "eye-roll", "blue-steel"])
    expect(await EmotionFaces.readIn(data, "elara", "eye-roll")).toMatchObject(asPng(png(2)))
    expect(await EmotionFaces.readIn(data, "elara", "happy")).toMatchObject(asPng(png(1)))
    const left = (await fs.readdir(path.join(data, "agent-avatars"))).filter((name) => name.includes("upload") || name.includes("part"))
    expect(left).toEqual([])
  })

  test("🔴 a set in JPEG or WebP is kept in its own format and each picture is served as what it is", async () => {
    const data = await scratch()
    const zip = deflatedZip([
      { name: "happy.jpg", bytes: jpeg(1) },
      { name: "sad.JPEG", bytes: jpeg(2) },
      { name: "eye-roll.webp", bytes: webp(3) },
      { name: "enraged.webp", bytes: jpeg(4) },
      { name: "bored.jpg", bytes: new TextEncoder().encode("not a picture") },
      { name: "._happy.jpg", bytes: jpeg(5) },
    ])
    expect(await EmotionFaces.importBytesIn(data, "elara", zip)).toEqual(["happy", "sad", "eye-roll", "enraged"])
    expect((await ZipStore.entries(EmotionFaces.setPathIn(data, "elara"))).map((entry) => entry.name)).toEqual([
      "happy.jpg",
      "sad.jpg",
      "eye-roll.webp",
      "enraged.jpg",
    ])
    expect(await EmotionFaces.readIn(data, "elara", "happy")).toMatchObject({ bytes: jpeg(1), mime: "image/jpeg" })
    expect(await EmotionFaces.readIn(data, "elara", "eye-roll")).toMatchObject({ bytes: webp(3), mime: "image/webp" })
    expect(await EmotionFaces.readIn(data, "elara", "enraged")).toMatchObject({ bytes: jpeg(4), mime: "image/jpeg" })
    expect(await EmotionFaces.readIn(data, "elara", "bored")).toBeUndefined()
  })

  test("🔴 a picture may be cached for good only when asked for under the set's current version, and a new set has a new one", async () => {
    const data = await scratch()
    await EmotionFaces.writeSetIn(data, "elara", [{ state: "happy", bytes: jpeg(1) }])
    const first = (await EmotionFaces.statusIn(data, "elara")).version!
    expect(first).toMatch(/^[0-9a-f]{16}$/)
    const picture = (await EmotionFaces.readIn(data, "elara", "happy"))!
    expect(picture.version).toBe(first)
    expect(EmotionFaces.cacheControl(first, picture)).toBe(EmotionFaces.CACHE_FOR_GOOD)
    expect(EmotionFaces.cacheControl(null, picture)).toBe(EmotionFaces.CACHE_NOT)
    expect(EmotionFaces.cacheControl("0123456789abcdef", picture)).toBe(EmotionFaces.CACHE_NOT)

    await EmotionFaces.writeSetIn(data, "elara", [{ state: "happy", bytes: jpeg(2) }])
    const second = (await EmotionFaces.statusIn(data, "elara")).version!
    expect(second).not.toBe(first)
    const changed = (await EmotionFaces.readIn(data, "elara", "happy"))!
    expect(changed.bytes).toEqual(jpeg(2))
    expect(EmotionFaces.cacheControl(first, changed)).toBe(EmotionFaces.CACHE_NOT)

    await EmotionFaces.clearIn(data, "elara")
    expect((await EmotionFaces.statusIn(data, "elara")).version).toBeUndefined()
  })

  test("a zip without a single emotion picture is refused and the set in place stays", async () => {
    const data = await scratch()
    await EmotionFaces.writeSetIn(data, "elara", [{ state: "happy", bytes: PNG }])
    await expect(EmotionFaces.importBytesIn(data, "elara", deflatedZip([{ name: "holiday.png", bytes: PNG }]))).rejects.toThrow(
      /no emotion picture/,
    )
    await expect(EmotionFaces.importBytesIn(data, "elara", new Uint8Array([1, 2, 3, 4]))).rejects.toThrow(/not a zip file/)
    expect(await EmotionFaces.listIn(data, "elara")).toEqual(["happy"])
  })

  test("a new set replaces the old one, and the list follows the file", async () => {
    const data = await scratch()
    await EmotionFaces.writeSetIn(data, "elara", [{ state: "happy", bytes: PNG }])
    expect(await EmotionFaces.listIn(data, "elara")).toEqual(["happy"])
    await EmotionFaces.writeSetIn(data, "elara", [{ state: "sad", bytes: PNG }])
    expect(await EmotionFaces.listIn(data, "elara")).toEqual(["sad"])
    await EmotionFaces.clearIn(data, "elara")
    expect(await EmotionFaces.listIn(data, "elara")).toEqual([])
  })

  test("🔴 pre-generating hands the avatar to NovaGarb as one emotions job and keeps what it draws as a zip", async () => {
    const data = await scratch()
    await EmotionFaces.writeSetIn(data, "elara", [{ state: "bored", bytes: PNG }])
    const { client, asked } = studio(["neutral.jpg", "happy.jpg", "eye-roll.jpg", "emotions.json", "sad.jpg", "not-a-state.jpg"])
    expect(EmotionFaces.start({ client, agentID: "elara", name: "Elara", avatar: PNG, subject: " woman ", dataDirectory: data })).toBe(true)
    expect(EmotionFaces.start({ client, agentID: "elara", name: "Elara", avatar: PNG, dataDirectory: data })).toBe(false)
    const status = await settled(data, "elara")
    expect(status.error).toBeUndefined()
    expect(status.faces).toEqual(["neutral", "happy", "eye-roll"])
    expect((await ZipStore.entries(EmotionFaces.setPathIn(data, "elara"))).map((entry) => entry.name)).toEqual([
      "neutral.jpg",
      "happy.jpg",
      "eye-roll.jpg",
    ])
    expect(asked.uploads).toEqual(["elara.png"])
    expect(asked.client).toEqual(["NovaClaw: Elara"])
    expect(asked.jobs).toEqual([
      {
        kind: "emotions",
        title: "Emotions of Elara",
        request: {
          image: "/uploads/elara.png",
          name: "Elara",
          size: EmotionFaces.FACE_SIZE,
          format: "jpeg",
          quality: 85,
          subject: "woman",
        },
      },
    ])
  })

  test("a run that fails says why and leaves the earlier set alone", async () => {
    const data = await scratch()
    await EmotionFaces.writeSetIn(data, "mira", [{ state: "happy", bytes: PNG }])
    const { client } = studio([], "failed")
    EmotionFaces.start({ client, agentID: "mira", name: "Mira", avatar: PNG, dataDirectory: data })
    const status = await settled(data, "mira")
    expect(status.error).toBe("the expression LoRA is not on the server")
    expect(status.faces).toEqual(["happy"])
  })
})
