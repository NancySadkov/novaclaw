export * as ArchiveAttachment from "./archive-attachment"

import { displayPath } from "../../util/path"


import { inflateRawSync } from "node:zlib"

const ARCHIVE_MIMES = new Set([
  "application/zip",
  "application/x-zip-compressed",
  "application/java-archive",
  "application/vnd.android.package-archive",
  "application/x-tar",
  "application/gzip",
  "application/x-gzip",
  "application/x-7z-compressed",
  "application/x-rar-compressed",
  "application/vnd.rar",
  "application/x-bzip2",
  "application/zstd",
  "application/x-xz",
])

const ARCHIVE_EXTS = new Set([
  "zip",
  "jar",
  "whl",
  "apk",
  "tar",
  "gz",
  "tgz",
  "bz2",
  "tbz",
  "xz",
  "txz",
  "zst",
  "7z",
  "rar",
])

const extensionOf = (name: string | undefined): string => {
  if (!name) return ""
  const index = name.lastIndexOf(".")
  return index === -1 ? "" : name.slice(index + 1).toLowerCase()
}

export const isArchive = (file: { readonly mime: string; readonly name?: string | undefined }): boolean => {
  const mime = (file.mime.split(";")[0] ?? "").trim().toLowerCase()
  if (ARCHIVE_MIMES.has(mime)) return true
  if (mime === "" || mime === "application/octet-stream") return ARCHIVE_EXTS.has(extensionOf(file.name))
  return false
}

export const isZip = (file: { readonly mime: string; readonly name?: string | undefined }): boolean => {
  const mime = (file.mime.split(";")[0] ?? "").trim().toLowerCase()
  if (mime === "application/zip" || mime === "application/x-zip-compressed") return true
  if (mime === "application/java-archive" || mime === "application/vnd.android.package-archive") return true
  if (mime !== "" && mime !== "application/octet-stream") return false
  return ["zip", "jar", "whl", "apk"].includes(extensionOf(file.name))
}

export interface ZipEntry {
  readonly name: string
  readonly size: number
  readonly compressedSize: number
  readonly method: number
  readonly offset: number
  readonly directory: boolean
}

const EOCD_SIGNATURE = 0x06054b50
const CD_SIGNATURE = 0x02014b50
const LOCAL_SIGNATURE = 0x04034b50

export const MAX_EXPANDED_ENTRY_BYTES = 16 * 1024 * 1024

export function readZipDirectory(bytes: Uint8Array): ZipEntry[] | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const floor = Math.max(0, bytes.length - 0x10000 - 22)
  let eocd = -1
  for (let i = bytes.length - 22; i >= floor; i--) {
    if (view.getUint32(i, true) === EOCD_SIGNATURE) {
      eocd = i
      break
    }
  }
  if (eocd === -1) return undefined

  const count = view.getUint16(eocd + 10, true)
  const cdOffset = view.getUint32(eocd + 16, true)
  if (cdOffset === 0xffffffff || count === 0xffff) return undefined
  if (cdOffset >= bytes.length) return undefined

  const entries: ZipEntry[] = []
  let cursor = cdOffset
  for (let index = 0; index < count; index++) {
    if (cursor + 46 > bytes.length) return undefined
    if (view.getUint32(cursor, true) !== CD_SIGNATURE) return undefined
    const method = view.getUint16(cursor + 10, true)
    const compressedSize = view.getUint32(cursor + 20, true)
    const size = view.getUint32(cursor + 24, true)
    const nameLength = view.getUint16(cursor + 28, true)
    const extraLength = view.getUint16(cursor + 30, true)
    const commentLength = view.getUint16(cursor + 32, true)
    const offset = view.getUint32(cursor + 42, true)
    const nameStart = cursor + 46
    if (nameStart + nameLength > bytes.length) return undefined
    const name = Buffer.from(bytes.subarray(nameStart, nameStart + nameLength)).toString("utf8")
    entries.push({ name, size, compressedSize, method, offset, directory: name.endsWith("/") })
    cursor = nameStart + nameLength + extraLength + commentLength
  }
  return entries
}

export function readZipEntry(bytes: Uint8Array, entry: ZipEntry): Uint8Array | undefined {
  if (entry.directory) return undefined
  if (entry.size > MAX_EXPANDED_ENTRY_BYTES) return undefined
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (entry.offset + 30 > bytes.length) return undefined
  if (view.getUint32(entry.offset, true) !== LOCAL_SIGNATURE) return undefined
  const nameLength = view.getUint16(entry.offset + 26, true)
  const extraLength = view.getUint16(entry.offset + 28, true)
  const start = entry.offset + 30 + nameLength + extraLength
  const end = start + entry.compressedSize
  if (end > bytes.length) return undefined
  const payload = bytes.subarray(start, end)
  if (entry.method === 0) return payload
  if (entry.method !== 8) return undefined
  try {
    return inflateRawSync(payload, { maxOutputLength: MAX_EXPANDED_ENTRY_BYTES })
  } catch {
    return undefined
  }
}

export function looksTextual(bytes: Uint8Array): boolean {
  if (bytes.length === 0) return true
  let control = 0
  const sample = bytes.subarray(0, 4096)
  for (const byte of sample) {
    if (byte === 0) return false
    if (byte < 9 || (byte > 13 && byte < 32)) control += 1
  }
  return control / sample.length <= 0.3
}

const NOISE = /(^|\/)(\.git\/|node_modules\/|__MACOSX\/|\.DS_Store$|\.venv\/|dist\/|build\/)/

export interface ArchiveDigestOptions {
  readonly budget?: number
  readonly perEntry?: number
  readonly maxListed?: number
}

const DEFAULTS = { budget: 60_000, perEntry: 16_000, maxListed: 400 } as const

const human = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function archiveDigest(input: {
  readonly bytes: Uint8Array | undefined
  readonly name: string | undefined
  readonly mime: string
  readonly path?: string | undefined
  readonly options?: ArchiveDigestOptions
}): string {
  const label = input.name ? ` ${input.name}` : ""
  const options = { ...DEFAULTS, ...input.options }

  if (input.bytes === undefined) {
    if (input.path) {
      return (
        `[Archive${label} (${input.mime}) is attached and lives on this host at ${displayPath(input.path)}. Its ` +
        `contents have NOT been shown to you — open it with your own tools if you need them, and do ` +
        `not describe or guess what is inside until you have.]`
      )
    }
    return (
      `[Archive${label} (${input.mime}) is attached, but its bytes did not reach this turn, so its ` +
      `contents are unknown to you. Say so rather than guessing what is inside.]`
    )
  }

  const total = input.bytes.length
  if (!isZip({ mime: input.mime, name: input.name })) {
    return (
      `[Archive${label} (${input.mime}, ${human(total)}) is attached. This kernel can only read ZIP ` +
      `containers, so its contents have NOT been shown to you. You have not seen inside it — do not ` +
      `describe or guess its contents. Ask the operator to re-attach it as a .zip, or to place it in your ` +
      `working folder so you can extract it with your own tools.]`
    )
  }

  const entries = readZipDirectory(input.bytes)
  if (entries === undefined) {
    return (
      `[Archive${label} (${human(total)}) is attached but could not be opened — it is truncated, ` +
      `encrypted, or in a ZIP variant this kernel does not read. You have not seen inside it; say so ` +
      `rather than describing its contents.]`
    )
  }

  const files = entries.filter((entry) => !entry.directory)
  const listed = files.slice(0, options.maxListed)
  const lines: string[] = []
  lines.push(
    `[Attached archive${label} — ${files.length} file${files.length === 1 ? "" : "s"}, ${human(total)} on disk.` +
      ` Its readable text contents are inlined below.]`,
  )
  lines.push("")
  lines.push("## Contents")
  for (const entry of listed) lines.push(`- ${entry.name} (${human(entry.size)})`)
  if (files.length > listed.length) lines.push(`- …and ${files.length - listed.length} more, not listed.`)

  const skipped: string[] = []
  let spent = 0
  const bodies: string[] = []
  for (const entry of files) {
    if (NOISE.test(entry.name)) {
      skipped.push(`${entry.name} — build or VCS noise`)
      continue
    }
    if (spent >= options.budget) {
      skipped.push(`${entry.name} — the inline budget was already spent`)
      continue
    }
    const raw = readZipEntry(input.bytes, entry)
    if (raw === undefined) {
      skipped.push(`${entry.name} — compression method ${entry.method} could not be read`)
      continue
    }
    if (!looksTextual(raw)) {
      skipped.push(`${entry.name} — binary`)
      continue
    }
    let text = Buffer.from(raw).toString("utf8")
    let note = ""
    if (text.length > options.perEntry) {
      text = text.slice(0, options.perEntry)
      note = `\n… truncated at ${options.perEntry} characters; ${human(entry.size)} in the archive.`
    }
    const remaining = options.budget - spent
    if (text.length > remaining) {
      text = text.slice(0, remaining)
      note = `\n… truncated: the archive's inline budget ran out here.`
    }
    spent += text.length
    bodies.push(`### ${entry.name}\n\`\`\`\n${text}${note}\n\`\`\``)
  }

  if (bodies.length > 0) {
    lines.push("")
    lines.push("## Files")
    lines.push(...bodies)
  }
  if (skipped.length > 0) {
    lines.push("")
    lines.push("## NOT shown to you")
    lines.push("You have not seen these. Do not describe or guess their contents.")
    for (const line of skipped.slice(0, options.maxListed)) lines.push(`- ${line}`)
    if (skipped.length > options.maxListed) {
      lines.push(`- …and ${skipped.length - options.maxListed} more, also not shown.`)
    }
  }
  return lines.join("\n")
}
