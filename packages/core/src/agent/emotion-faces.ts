export * as EmotionFaces from "./emotion-faces"

import { Directory } from "../util/directory"
import { createHash, randomUUID } from "node:crypto"
import fs from "node:fs/promises"
import path from "node:path"
import { Emotion } from "../emotion"
import { Global } from "../global"
import { NovaGarbClient } from "../novagarb/client"
import { ZipStore } from "../util/zip-store"
import { Avatar } from "./avatar"

export const FACE_SIZE = 512
export const FACE_FORMAT = "jpeg"
export const FACE_QUALITY = 85
export const MAX_FACE_BYTES = 16 * 1024 * 1024
export const MAX_SET_BYTES = 512 * 1024 * 1024
const JOB_WAIT_SECONDS = 25

export type PictureType = "png" | "jpeg" | "webp"

const EXTENSION: Readonly<Record<PictureType, string>> = { png: "png", jpeg: "jpg", webp: "webp" }
export const MIME: Readonly<Record<PictureType, string>> = { png: "image/png", jpeg: "image/jpeg", webp: "image/webp" }

const starts = (bytes: Uint8Array, at: number, magic: readonly number[]) => magic.every((byte, index) => bytes[at + index] === byte)

export const pictureType = (bytes: Uint8Array): PictureType | undefined =>
  starts(bytes, 0, [0x89, 0x50, 0x4e, 0x47])
    ? "png"
    : starts(bytes, 0, [0xff, 0xd8, 0xff])
      ? "jpeg"
      : starts(bytes, 0, [0x52, 0x49, 0x46, 0x46]) && starts(bytes, 8, [0x57, 0x45, 0x42, 0x50])
        ? "webp"
        : undefined

export interface Progress {
  readonly running: boolean
  readonly done: number
  readonly total: number
  readonly message?: string
  readonly error?: string
}

export interface Status extends Progress {
  readonly faces: readonly string[]
  readonly version?: string
}

export interface Face {
  readonly state: string
  readonly bytes: Uint8Array
}

export interface Picture {
  readonly bytes: Uint8Array
  readonly mime: string
  readonly version: string
}

interface Index {
  readonly stamp: string
  readonly version: string
  readonly faces: ReadonlyMap<string, ZipStore.Entry>
}

const EMPTY: Index = { stamp: "", version: "", faces: new Map() }
const VERSION_CHARS = 16

const idle: Progress = { running: false, done: 0, total: 0 }
const progress = new Map<string, Progress>()
const indexes = new Map<string, Index>()

const keyOf = (agentID: string) => createHash("sha256").update(agentID).digest("hex")

export const setPathIn = (dataDirectory: string, agentID: string) =>
  path.join(Avatar.rootIn(dataDirectory), `${keyOf(agentID)}-emotions.zip`)

const looseDirIn = (dataDirectory: string, agentID: string) =>
  path.join(Avatar.rootIn(dataDirectory), `${keyOf(agentID)}-emotions`)

export const isPicture = (bytes: Uint8Array) => pictureType(bytes) !== undefined

export const stateOfFile = (name: string): string | undefined => {
  if (name.split(/[\\/]/).some((part) => part.startsWith("__MACOSX") || part.startsWith("._"))) return undefined
  const base = /([^\\/]+)\.(?:png|jpe?g|webp)$/i.exec(name)?.[1]
  return base === undefined ? undefined : Emotion.named(base)?.id
}

const indexOf = async (file: string): Promise<Index> => {
  const stat = await fs.stat(file).catch(() => undefined)
  if (stat === undefined) {
    indexes.delete(file)
    return EMPTY
  }
  const stamp = `${stat.mtimeMs}:${stat.size}`
  const known = indexes.get(file)
  if (known?.stamp === stamp) return known
  const faces = new Map<string, ZipStore.Entry>()
  for (const entry of await ZipStore.entries(file).catch(() => [] as readonly ZipStore.Entry[])) {
    const state = stateOfFile(entry.name)
    if (state !== undefined && !faces.has(state)) faces.set(state, entry)
  }
  const bytes = await fs.readFile(file).catch(() => undefined)
  if (bytes === undefined) return EMPTY
  const index: Index = { stamp, version: createHash("sha256").update(bytes).digest("hex").slice(0, VERSION_CHARS), faces }
  indexes.set(file, index)
  return index
}

export const listIn = async (dataDirectory: string, agentID: string): Promise<readonly string[]> => {
  const { faces } = await indexOf(setPathIn(dataDirectory, agentID))
  return Emotion.STATES.flatMap((state) => (faces.has(state.id) ? [state.id] : []))
}

export const versionIn = async (dataDirectory: string, agentID: string): Promise<string | undefined> =>
  (await indexOf(setPathIn(dataDirectory, agentID))).version || undefined

export const readIn = async (dataDirectory: string, agentID: string, state: string): Promise<Picture | undefined> => {
  const known = Emotion.byId(state)
  if (known === undefined) return undefined
  const file = setPathIn(dataDirectory, agentID)
  const index = await indexOf(file)
  const entry = index.faces.get(known.id)
  if (entry === undefined) return undefined
  const bytes = await ZipStore.read(file, entry, MAX_FACE_BYTES).catch(() => undefined)
  const type = bytes === undefined ? undefined : pictureType(bytes)
  return bytes === undefined || type === undefined ? undefined : { bytes, mime: MIME[type], version: index.version }
}

const REPLACE_ATTEMPTS = 40
const REPLACE_WAIT_MS = 50

const replaceFile = async (from: string, to: string): Promise<void> => {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fs.rename(from, to)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (attempt >= REPLACE_ATTEMPTS || (code !== "EPERM" && code !== "EBUSY" && code !== "EACCES")) throw error
      await new Promise((resolve) => setTimeout(resolve, REPLACE_WAIT_MS))
    }
  }
}

export const writeSetIn = async (
  dataDirectory: string,
  agentID: string,
  faces: AsyncIterable<Face> | Iterable<Face>,
): Promise<readonly string[]> => {
  const target = setPathIn(dataDirectory, agentID)
  const part = `${target}.${randomUUID()}.part`
  await Directory.ensure(path.dirname(target))
  const kept: string[] = []
  const valid = async function* () {
    for await (const face of faces) {
      const known = Emotion.byId(face.state)
      const type = pictureType(face.bytes)
      if (known === undefined || type === undefined || kept.includes(known.id) || face.bytes.length > MAX_FACE_BYTES) continue
      kept.push(known.id)
      yield { name: `${known.id}.${EXTENSION[type]}`, bytes: face.bytes }
    }
  }
  try {
    await ZipStore.write(part, valid())
    if (kept.length === 0)
      throw new Error(
        "There is no emotion picture in this set: each must be a PNG, JPEG or WebP picture named after an emotion state, such as happy.webp.",
      )
    await replaceFile(part, target)
  } finally {
    await fs.rm(part, { force: true })
  }
  indexes.delete(target)
  await fs.rm(looseDirIn(dataDirectory, agentID), { recursive: true, force: true })
  return kept
}

export const importIn = async (dataDirectory: string, agentID: string, zipFile: string): Promise<readonly string[]> => {
  const entries = await ZipStore.entries(zipFile)
  const faces = async function* () {
    for (const entry of entries) {
      const state = stateOfFile(entry.name)
      if (state === undefined || entry.size > MAX_FACE_BYTES) continue
      const bytes = await ZipStore.read(zipFile, entry, MAX_FACE_BYTES).catch(() => undefined)
      if (bytes !== undefined) yield { state, bytes }
    }
  }
  return writeSetIn(dataDirectory, agentID, faces())
}

export const importBytesIn = async (dataDirectory: string, agentID: string, zip: Uint8Array): Promise<readonly string[]> => {
  if (zip.length > MAX_SET_BYTES) throw new Error(`An emotion set may be at most ${MAX_SET_BYTES / 1024 / 1024} MB.`)
  const upload = path.join(Avatar.rootIn(dataDirectory), `${keyOf(agentID)}-emotions.${randomUUID()}.upload`)
  await Directory.ensure(path.dirname(upload))
  await fs.writeFile(upload, zip)
  try {
    return await importIn(dataDirectory, agentID, upload)
  } finally {
    await fs.rm(upload, { force: true })
  }
}

export const clearIn = async (dataDirectory: string, agentID: string) => {
  const target = setPathIn(dataDirectory, agentID)
  indexes.delete(target)
  await fs.rm(target, { force: true })
  await fs.rm(looseDirIn(dataDirectory, agentID), { recursive: true, force: true })
}

export const statusIn = async (dataDirectory: string, agentID: string): Promise<Status> => {
  const version = await versionIn(dataDirectory, agentID)
  return {
    ...(progress.get(agentID) ?? idle),
    faces: await listIn(dataDirectory, agentID),
    ...(version === undefined ? {} : { version }),
  }
}

export const CACHE_FOR_GOOD = "private, max-age=31536000, immutable"
export const CACHE_NOT = "no-cache"

export const cacheControl = (asked: string | null | undefined, picture: Picture) =>
  asked !== undefined && asked !== null && asked === picture.version ? CACHE_FOR_GOOD : CACHE_NOT

export interface GenerateInput {
  readonly client: NovaGarbClient.Client
  readonly agentID: string
  readonly name: string
  readonly avatar: Uint8Array
  readonly subject?: string
  readonly dataDirectory?: string
}

const run = async (input: GenerateInput, dataDirectory: string): Promise<void> => {
  const uploaded = await input.client.upload(`${input.agentID.replace(/[^\w.-]+/g, "_")}.png`, input.avatar)
  const [submitted] = await input.client.submit(
    [
      {
        kind: "emotions",
        title: `Emotions of ${input.name}`,
        request: {
          image: uploaded,
          name: input.name,
          size: FACE_SIZE,
          format: FACE_FORMAT,
          quality: FACE_QUALITY,
          ...(input.subject?.trim() ? { subject: input.subject.trim() } : {}),
        },
      },
    ],
    `NovaClaw: ${input.name}`,
  )
  if (submitted === undefined) throw new Error("NovaGarb did not queue the job.")
  let job = submitted
  let seen: string | undefined
  while (!NovaGarbClient.ended(job.status)) {
    progress.set(input.agentID, {
      running: true,
      done: job.progress?.done ?? 0,
      total: job.progress?.total ?? Emotion.STATES.length,
      ...(job.message === undefined ? {} : { message: job.message }),
    })
    const polled = await input.client.job(job.id, { waitSeconds: JOB_WAIT_SECONDS, ...(seen === undefined ? {} : { seen }) })
    job = polled.job
    seen = polled.seen
  }
  if (job.status !== "done") throw new Error(job.error ?? `NovaGarb ${job.status} the job.`)
  const drawn = job.files.flatMap((file) => {
    const state = stateOfFile(file.name)
    return state === undefined ? [] : [{ state, index: file.index }]
  })
  let fetched = 0
  const faces = async function* () {
    for (const face of drawn) {
      const bytes = await input.client.file(job.id, face.index)
      progress.set(input.agentID, { running: true, done: ++fetched, total: drawn.length, message: "Saving the pictures" })
      yield { state: face.state, bytes }
    }
  }
  const kept = await writeSetIn(dataDirectory, input.agentID, faces())
  progress.set(input.agentID, { running: false, done: kept.length, total: kept.length })
}

export const start = (input: GenerateInput): boolean => {
  if (progress.get(input.agentID)?.running === true) return false
  progress.set(input.agentID, { running: true, done: 0, total: Emotion.STATES.length, message: "Waiting for NovaGarb" })
  void run(input, input.dataDirectory ?? Global.Path.data).catch((error: unknown) => {
    progress.set(input.agentID, {
      running: false,
      done: 0,
      total: 0,
      error: error instanceof Error ? error.message : String(error),
    })
  })
  return true
}

export const list = (agentID: string) => listIn(Global.Path.data, agentID)
export const read = (agentID: string, state: string) => readIn(Global.Path.data, agentID, state)
export const status = (agentID: string) => statusIn(Global.Path.data, agentID)
export const clear = (agentID: string) => clearIn(Global.Path.data, agentID)
export const importBytes = (agentID: string, zip: Uint8Array) => importBytesIn(Global.Path.data, agentID, zip)
export const setPath = (agentID: string) => setPathIn(Global.Path.data, agentID)
