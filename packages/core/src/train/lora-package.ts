export * as LoraPackage from "./lora-package"

import { Directory } from "../util/directory"
import { createReadStream, existsSync } from "node:fs"
import path from "node:path"
import { ZipStore } from "../util/zip-store"
import type * as TrainStore from "./store"

export const FORMAT = "novaclaw.lora/1"
export const MANIFEST_FILE = "nova-lora.json"
export const DATASET_FILE = "dataset.jsonl"
export const ARCHIVE_FILE = "adapter.tar"
export const EXTENSION = ".nova-lora.zip"

const MANIFEST_LIMIT = 64 * 1024

export interface Manifest {
  readonly format: typeof FORMAT
  readonly adapter: string
  readonly model: string
  readonly trained: number
  readonly exported: number
  readonly trainedBy?: string
  readonly epochs?: number
  readonly loss?: number
  readonly validationLoss?: number
  readonly examples?: number
  readonly dataset?: string
}

export const manifestOf = (input: {
  readonly adapter: string
  readonly model: string
  readonly run?: TrainStore.Run
  readonly trainedBy?: string
  readonly now: number
}): Manifest => ({
  format: FORMAT,
  adapter: input.adapter,
  model: input.model,
  trained: input.run?.finished ?? input.run?.started ?? input.now,
  exported: input.now,
  ...(input.trainedBy === undefined ? {} : { trainedBy: input.trainedBy }),
  ...(input.run?.epochs === undefined ? {} : { epochs: input.run.epochs }),
  ...(input.run?.loss === undefined ? {} : { loss: input.run.loss }),
  ...(input.run?.validationLoss === undefined ? {} : { validationLoss: input.run.validationLoss }),
  ...(input.run?.examples === undefined ? {} : { examples: input.run.examples }),
  ...(input.run?.dataset === undefined ? {} : { dataset: path.basename(input.run.dataset) }),
})

const finite = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) ? value : undefined)
const text = (value: unknown): string | undefined => (typeof value === "string" && value.trim() !== "" ? value.trim() : undefined)

export type Read = { readonly ok: true; readonly manifest: Manifest } | { readonly ok: false; readonly error: string }

export const readManifest = (raw: unknown): Read => {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: `${MANIFEST_FILE} is not an object` }
  const input = raw as Record<string, unknown>
  if (input["format"] !== FORMAT) return { ok: false, error: `this is not a NovaClaw LoRA package (${MANIFEST_FILE} says format ${JSON.stringify(input["format"] ?? null)}, not ${FORMAT})` }
  const adapter = text(input["adapter"])
  const model = text(input["model"])
  if (adapter === undefined || model === undefined) return { ok: false, error: `${MANIFEST_FILE} names no adapter or no base model` }
  const optional = {
    trainedBy: text(input["trainedBy"]),
    epochs: finite(input["epochs"]),
    loss: finite(input["loss"]),
    validationLoss: finite(input["validationLoss"]),
    examples: finite(input["examples"]),
    dataset: text(input["dataset"]),
  }
  return {
    ok: true,
    manifest: {
      format: FORMAT,
      adapter,
      model,
      trained: finite(input["trained"]) ?? 0,
      exported: finite(input["exported"]) ?? 0,
      ...Object.fromEntries(Object.entries(optional).filter(([, value]) => value !== undefined)),
    },
  }
}

export const loadedName = (slug: string, now: number, random: () => number = Math.random): string => {
  const date = new Date(now)
  const pad = (value: number) => String(value).padStart(2, "0")
  const stamp = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}`
  return `${slug}-${stamp}-${random().toString(36).slice(2, 6).padEnd(4, "0")}-loaded`
}

export const write = async (input: {
  readonly file: string
  readonly manifest: Manifest
  readonly dataset?: string
  readonly archive: AsyncIterable<Uint8Array>
}): Promise<void> => {
  await Directory.ensure(path.dirname(input.file))
  const items: ZipStore.Item[] = [{ name: MANIFEST_FILE, bytes: new TextEncoder().encode(JSON.stringify(input.manifest, null, 2)) }]
  if (input.dataset !== undefined && existsSync(input.dataset)) items.push({ name: DATASET_FILE, chunks: createReadStream(input.dataset) })
  items.push({ name: ARCHIVE_FILE, chunks: input.archive })
  await ZipStore.write(input.file, items)
}

export interface Opened {
  readonly ok: true
  readonly manifest: Manifest
  readonly archive: () => AsyncIterable<Uint8Array>
  readonly dataset?: () => AsyncIterable<Uint8Array>
}

const rangeReader = (file: string, range: { readonly start: number; readonly end: number }) => () =>
  range.end > range.start ? createReadStream(file, { start: range.start, end: range.end - 1 }) : (async function* () {})()

export const open = async (file: string): Promise<Opened | { readonly ok: false; readonly error: string }> => {
  let entries: readonly ZipStore.Entry[]
  try {
    entries = await ZipStore.entries(file)
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
  const named = (name: string) => entries.find((entry) => entry.name === name)
  const manifestEntry = named(MANIFEST_FILE)
  const archiveEntry = named(ARCHIVE_FILE)
  if (manifestEntry === undefined || archiveEntry === undefined)
    return { ok: false, error: `this zip is not a NovaClaw LoRA package: it needs ${MANIFEST_FILE} and ${ARCHIVE_FILE}` }
  let raw: unknown
  try {
    raw = JSON.parse(new TextDecoder().decode(await ZipStore.read(file, manifestEntry, MANIFEST_LIMIT)))
  } catch (error) {
    return { ok: false, error: `${MANIFEST_FILE} could not be read: ${error instanceof Error ? error.message : String(error)}` }
  }
  const manifest = readManifest(raw)
  if (!manifest.ok) return manifest
  let archive: { readonly start: number; readonly end: number }
  try {
    archive = await ZipStore.storedRange(file, archiveEntry)
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
  const datasetEntry = named(DATASET_FILE)
  const dataset = datasetEntry === undefined ? undefined : await ZipStore.storedRange(file, datasetEntry).catch(() => undefined)
  return {
    ok: true,
    manifest: manifest.manifest,
    archive: rangeReader(file, archive),
    ...(dataset === undefined ? {} : { dataset: rangeReader(file, dataset) }),
  }
}
