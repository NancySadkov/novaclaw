import { existsSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import path from "node:path"
import * as Genome from "./genome"
import * as JsonLines from "./json-lines"
import { Directory } from "../util/directory"
import { Zip } from "../util/zip"

export const HEADER_FILE = "_genome.json"
export const GENE_EXTENSION = ".json"
export const ZIP_EXTENSION = ".zip"

export type Form = "folder" | "zip" | "file"

export type Opened =
  | {
      readonly ok: true
      readonly document: Genome.Document
      readonly form: Form
      readonly folder?: string
      readonly convertedFrom?: "conversations"
      readonly where?: JsonLines.Where
    }
  | { readonly ok: false; readonly error: string }

export interface Part {
  readonly name: string
  readonly text: string
}

const isObject = (raw: unknown): raw is Record<string, unknown> => raw !== null && typeof raw === "object" && !Array.isArray(raw)

const fail = (error: string) => ({ ok: false as const, error })

const textOf = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`

export const headerOf = (document: Genome.Document): Record<string, unknown> => {
  const { sections: _sections, ...header } = document
  return header
}

export const geneOf = (section: Genome.Section): Record<string, unknown> => {
  const { id: _id, ...gene } = section
  return { format: Genome.GENE_FORMAT, ...gene }
}

export const geneFileOf = (id: string): string => `${id}${GENE_EXTENSION}`

export const headerText = (document: Genome.Document): string => textOf(headerOf(document))

export const geneText = (section: Genome.Section): string => textOf(geneOf(section))

export const partsOf = (document: Genome.Document): readonly Part[] => [
  { name: HEADER_FILE, text: headerText(document) },
  ...document.sections.map((section) => ({ name: geneFileOf(section.id), text: geneText(section) })),
]

const parsedPart = (part: Part): Genome.Checked<unknown> => {
  const located = JsonLines.located(part.text)
  if (!located.ok) return fail(`${part.name} line ${located.line}: ${located.error}`)
  return { ok: true, value: JSON.parse(part.text) }
}

const assembled = (parts: readonly Part[]): Opened => {
  const header = parts.find((part) => part.name === HEADER_FILE)
  if (header === undefined) return fail(`a genome folder holds ${HEADER_FILE}, the header every gene shares`)
  const headerRead = parsedPart(header)
  if (!headerRead.ok) return headerRead
  if (!isObject(headerRead.value)) return fail(`${HEADER_FILE} is not a JSON object`)
  if (headerRead.value.sections !== undefined)
    return fail(`${HEADER_FILE} lists no genes: each gene is its own <id>.json next to it, so remove sections from the header`)
  const genes = parts.filter((part) => part.name !== HEADER_FILE).sort((left, right) => left.name.localeCompare(right.name))
  const sections: Record<string, unknown>[] = []
  for (const gene of genes) {
    const id = gene.name.slice(0, -GENE_EXTENSION.length)
    if (!Genome.SECTION_ID.test(id))
      return fail(`${gene.name}: a gene's file name is its id, lowercase letters, digits and dashes starting with a letter, like crypto-bro.json`)
    const read = parsedPart(gene)
    if (!read.ok) return read
    if (!isObject(read.value) || read.value.format !== Genome.GENE_FORMAT)
      return fail(`${gene.name} is not a gene: a gene is a JSON object with format ${Genome.GENE_FORMAT}`)
    if (read.value.id !== undefined) return fail(`${gene.name}: a gene's id is its file name; remove id`)
    const { format: _format, ...section } = read.value
    sections.push({ id, ...section })
  }
  const headerWhere = JsonLines.whereIn(header.text, HEADER_FILE)
  const geneWheres = genes.map((gene) => JsonLines.whereIn(gene.text, gene.name))
  const where: JsonLines.Where = (at) =>
    at[0] === "sections" && typeof at[1] === "number" && geneWheres[at[1]] !== undefined ? geneWheres[at[1]]!(at.slice(2)) : headerWhere(at)
  const read = Genome.documentOf({ ...headerRead.value, sections })
  if (!read.ok) {
    const spot = read.at === undefined ? undefined : where(read.at)
    return fail(spot === undefined ? read.error : `${JsonLines.spotText(spot)}: ${read.error}`)
  }
  return { ok: true, document: read.value, form: "folder", where }
}

const folderParts = (folder: string): readonly Part[] | string => {
  let names: string[]
  try {
    names = readdirSync(folder)
  } catch {
    return `${folder} cannot be read on this machine`
  }
  const parts: Part[] = []
  for (const name of names.filter((entry) => entry.toLowerCase().endsWith(GENE_EXTENSION))) {
    const file = path.join(folder, name)
    if (!statSync(file).isFile()) continue
    parts.push({ name, text: readFileSync(file, "utf8") })
  }
  return parts
}

const zipParts = (bytes: Uint8Array): readonly Part[] | string => {
  let entries: readonly Zip.Entry[]
  try {
    entries = Zip.decode(bytes)
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
  const files = entries.filter((entry) => !entry.directory)
  const header = files.find((entry) => entry.name === HEADER_FILE || entry.name.endsWith(`/${HEADER_FILE}`))
  if (header === undefined) return `the ZIP holds no ${HEADER_FILE}`
  const prefix = header.name.slice(0, -HEADER_FILE.length)
  const decoder = new TextDecoder("utf-8", { fatal: true })
  const parts: Part[] = []
  for (const entry of files) {
    if (!entry.name.startsWith(prefix)) continue
    const name = entry.name.slice(prefix.length)
    if (name.includes("/") || !name.toLowerCase().endsWith(GENE_EXTENSION)) continue
    try {
      parts.push({ name, text: decoder.decode(entry.bytes) })
    } catch {
      return `${entry.name} is not UTF-8 text`
    }
  }
  return parts
}

export const isFolder = (target: string): boolean => {
  try {
    return statSync(target).isDirectory() && existsSync(path.join(target, HEADER_FILE))
  } catch {
    return false
  }
}

export const folderOf = (target: string): string | undefined => (isFolder(target.trim()) ? target.trim() : undefined)

const isDirectory = (target: string): boolean => {
  try {
    return statSync(target).isDirectory()
  } catch {
    return false
  }
}

export const fromParts = (parts: readonly Part[]): Opened => assembled(parts)

export const fromZip = (bytes: Uint8Array): Opened => {
  const parts = zipParts(bytes)
  if (typeof parts === "string") return fail(parts)
  const opened = assembled(parts)
  return opened.ok ? { ...opened, form: "zip" } : opened
}

export const open = (target: string): Opened => {
  const chosen = target.trim()
  const folder = folderOf(chosen)
  if (folder !== undefined) {
    const parts = folderParts(folder)
    if (typeof parts === "string") return fail(parts)
    const opened = assembled(parts)
    return opened.ok ? { ...opened, folder } : fail(`${folder}: ${opened.error}`)
  }
  if (isDirectory(chosen))
    return fail(`${chosen} is not a genome: ${HEADER_FILE} is missing. A genome folder holds ${HEADER_FILE}, the header every gene shares, and one <id>.json per gene`)
  if (path.basename(chosen) === HEADER_FILE) return fail(`${chosen} is a genome's header: choose the folder that holds it, or a genome zip`)
  let bytes: Buffer
  try {
    bytes = readFileSync(chosen)
  } catch {
    return fail(`${chosen} cannot be read on this machine`)
  }
  if (chosen.toLowerCase().endsWith(ZIP_EXTENSION)) {
    const opened = fromZip(bytes)
    return opened.ok ? opened : fail(`${chosen}: ${opened.error}`)
  }
  const source = bytes.toString("utf8")
  const opened = Genome.parse(source)
  if (!opened.ok) return fail(`${chosen}: ${opened.error}`)
  return {
    ok: true,
    document: opened.document,
    form: "file",
    ...(opened.convertedFrom === undefined ? { where: JsonLines.whereIn(source) } : { convertedFrom: opened.convertedFrom }),
  }
}

const replaced = (file: string, text: string): boolean => {
  if (existsSync(file) && readFileSync(file, "utf8") === text) return false
  const staging = `${file}.${process.pid}.saving`
  writeFileSync(staging, text, "utf8")
  renameSync(staging, file)
  return true
}

const isGeneFile = (file: string): boolean => {
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"))
    return isObject(parsed) && parsed.format === Genome.GENE_FORMAT
  } catch {
    return false
  }
}

export interface Written {
  readonly written: readonly string[]
  readonly removed: readonly string[]
}

export const writeHeader = (folder: string, document: Genome.Document): boolean => {
  Directory.ensureSync(folder)
  return replaced(path.join(folder, HEADER_FILE), headerText(document))
}

export const writeGene = (folder: string, section: Genome.Section): boolean => {
  Directory.ensureSync(folder)
  return replaced(path.join(folder, geneFileOf(section.id)), geneText(section))
}

export const removeGene = (folder: string, id: string): boolean => {
  const file = path.join(folder, geneFileOf(id))
  if (!Genome.SECTION_ID.test(id) || !existsSync(file) || !isGeneFile(file)) return false
  rmSync(file)
  return true
}

export const write = (folder: string, document: Genome.Document): Written => {
  const written: string[] = []
  if (writeHeader(folder, document)) written.push(HEADER_FILE)
  for (const section of document.sections) if (writeGene(folder, section)) written.push(geneFileOf(section.id))
  const kept = new Set(document.sections.map((section) => geneFileOf(section.id)))
  const removed: string[] = []
  for (const name of readdirSync(folder)) {
    if (name === HEADER_FILE || kept.has(name) || !name.endsWith(GENE_EXTENSION)) continue
    if (removeGene(folder, name.slice(0, -GENE_EXTENSION.length))) removed.push(name)
  }
  return { written, removed }
}

export const zipOf = (document: Genome.Document, now: number = Date.now()): Uint8Array =>
  Zip.encode(
    partsOf(document).map((part) => ({ name: part.name, directory: false, bytes: new TextEncoder().encode(part.text), mtimeMs: now })),
  )

export const freeFolder = (parent: string, stem: string): string => {
  for (let index = 1; ; index++) {
    const folder = path.join(parent, index === 1 ? stem : `${stem}-${index}`)
    if (!existsSync(folder)) return folder
  }
}

export const stampOf = (target: string): string | undefined => {
  const folder = folderOf(target)
  try {
    if (folder === undefined) {
      const stat = statSync(target.trim())
      return `${stat.mtimeMs}:${stat.size}`
    }
    const stats = readdirSync(folder)
      .filter((name) => name.toLowerCase().endsWith(GENE_EXTENSION))
      .sort()
      .map((name) => {
        const stat = statSync(path.join(folder, name))
        return `${name}:${stat.mtimeMs}:${stat.size}`
      })
    return stats.join("|")
  } catch {
    return undefined
  }
}
