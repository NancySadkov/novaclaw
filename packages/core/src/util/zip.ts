export * as Zip from "./zip"

import { deflateRawSync, inflateRawSync } from "node:zlib"

export const COMPRESSED_CAP = 32 * 1024 * 1024
export const EXPANDED_CAP = 64 * 1024 * 1024
export const FILE_CAP = 16 * 1024 * 1024
export const ENTRY_CAP = 512

const ZIP_LOCAL = 0x04034b50
const ZIP_CENTRAL = 0x02014b50
const ZIP_END = 0x06054b50
const ZIP_UTF8 = 0x0800
const ZIP_DESCRIPTOR = 0x0008
const ZIP_DEFLATE_OPTIONS = 0x0006
const ZIP_ALLOWED_FLAGS = ZIP_UTF8 | ZIP_DESCRIPTOR
const ZIP64_EXTRA = 0x0001
const CP437_HIGH = Array.from(
  "ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐" +
    "└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ",
)

export interface Entry {
  readonly name: string
  readonly directory: boolean
  readonly bytes: Uint8Array
}

const crcTable = (() => {
  const table = new Uint32Array(256)
  for (let value = 0; value < 256; value++) {
    let crc = value
    for (let bit = 0; bit < 8; bit++) crc = (crc & 1) === 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1
    table[value] = crc >>> 0
  }
  return table
})()

const crc32 = (bytes: Uint8Array): number => {
  let crc = 0xffffffff
  for (const byte of bytes) crc = (crcTable[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

export const zipError = (message: string): Error => new Error(`That ZIP cannot be imported: ${message}`)

const zipExtraHas = (bytes: Buffer, offset: number, length: number, wanted: number): boolean => {
  const end = offset + length
  let cursor = offset
  while (cursor < end) {
    if (cursor + 4 > end) throw zipError("an extra field is truncated")
    const id = bytes.readUInt16LE(cursor)
    const size = bytes.readUInt16LE(cursor + 2)
    cursor += 4
    if (cursor + size > end) throw zipError("an extra field is truncated")
    if (id === wanted) return true
    cursor += size
  }
  return false
}

const decodeZipName = (bytes: Buffer, flags: number): string => {
  if ((flags & ZIP_UTF8) === 0) {
    return [...bytes].map((byte) => (byte < 0x80 ? String.fromCharCode(byte) : CP437_HIGH[byte - 0x80]!)).join("")
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  } catch {
    throw zipError("an entry name is not valid UTF-8")
  }
}

export const safeName = (raw: string, directory: boolean): { name: string; key: string } => {
  if (raw.includes("\0") || raw.includes("\\")) throw zipError("entry names must use plain relative paths")
  if (raw.startsWith("/") || /^[A-Za-z]:/.test(raw) || raw.startsWith("//"))
    throw zipError(`absolute path refused: ${raw}`)
  const name = directory && raw.endsWith("/") ? raw.slice(0, -1) : raw
  const parts = name.split("/")
  if (name === "" || parts.some((part) => part === "" || part === "." || part === ".."))
    throw zipError(`path traversal refused: ${raw}`)
  if (parts.length > 32 || Buffer.byteLength(raw, "utf8") > 1024)
    throw zipError(`entry path is too deep or long: ${raw}`)
  for (const part of parts) {
    if (/[\x00-\x1f<>:"|?*]/.test(part) || /[ .]$/.test(part)) throw zipError(`entry name is not portable: ${raw}`)
    const stem = part.split(".", 1)[0]?.toUpperCase()
    if (stem && /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/.test(stem))
      throw zipError(`entry name is reserved on Windows: ${raw}`)
  }
  return { name, key: parts.map((part) => part.normalize("NFC").toLowerCase()).join("/") }
}

interface ParsedCentralEntry {
  readonly name: string
  readonly key: string
  readonly directory: boolean
  readonly flags: number
  readonly method: number
  readonly crc: number
  readonly compressedSize: number
  readonly expandedSize: number
  readonly localOffset: number
}

export const decode = (archive: Uint8Array): Entry[] => {
  if (archive.byteLength > COMPRESSED_CAP)
    throw zipError(`it is over the ${COMPRESSED_CAP / 1024 / 1024} MB compressed limit`)
  if (archive.byteLength < 22) throw zipError("it is not a complete ZIP file")
  const bytes = Buffer.from(archive.buffer, archive.byteOffset, archive.byteLength)
  const earliest = Math.max(0, bytes.length - 65_557)
  let endOffset = -1
  for (let cursor = bytes.length - 22; cursor >= earliest; cursor--) {
    if (bytes.readUInt32LE(cursor) !== ZIP_END) continue
    const candidateComment = bytes.readUInt16LE(cursor + 20)
    if (cursor + 22 + candidateComment !== bytes.length) continue
    const candidateCentralSize = bytes.readUInt32LE(cursor + 12)
    const candidateCentralOffset = bytes.readUInt32LE(cursor + 16)
    if (
      candidateCentralSize !== 0xffffffff &&
      candidateCentralOffset !== 0xffffffff &&
      candidateCentralOffset + candidateCentralSize !== cursor
    )
      continue
    const candidateEntries = bytes.readUInt16LE(cursor + 10)
    if (
      candidateEntries > 0 &&
      candidateCentralOffset !== 0xffffffff &&
      (candidateCentralOffset + 4 > cursor || bytes.readUInt32LE(candidateCentralOffset) !== ZIP_CENTRAL)
    )
      continue
    endOffset = cursor
    break
  }
  if (endOffset < 0) throw zipError("the end record is missing")
  const commentLength = bytes.readUInt16LE(endOffset + 20)
  if (endOffset + 22 + commentLength !== bytes.length) throw zipError("the end record is malformed")
  const disk = bytes.readUInt16LE(endOffset + 4)
  const centralDisk = bytes.readUInt16LE(endOffset + 6)
  const diskEntries = bytes.readUInt16LE(endOffset + 8)
  const totalEntries = bytes.readUInt16LE(endOffset + 10)
  const centralSize = bytes.readUInt32LE(endOffset + 12)
  const centralOffset = bytes.readUInt32LE(endOffset + 16)
  if (disk !== 0 || centralDisk !== 0 || diskEntries !== totalEntries) throw zipError("multi-disk ZIPs are unsupported")
  if (totalEntries === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff)
    throw zipError("ZIP64 archives are unsupported")
  if (totalEntries === 0) throw zipError("it is empty")
  if (totalEntries > ENTRY_CAP) throw zipError(`it has more than ${ENTRY_CAP} files and folders`)
  if (centralOffset + centralSize !== endOffset) throw zipError("the central directory is malformed")

  const entries: ParsedCentralEntry[] = []
  const byKey = new Map<string, boolean>()
  const componentSpellings = new Map<string, string>()
  let centralCursor = centralOffset
  let expandedTotal = 0
  let compressedTotal = 0
  for (let index = 0; index < totalEntries; index++) {
    if (centralCursor + 46 > endOffset || bytes.readUInt32LE(centralCursor) !== ZIP_CENTRAL)
      throw zipError("a central-directory entry is malformed")
    const madeBy = bytes.readUInt16LE(centralCursor + 4)
    const needed = bytes.readUInt16LE(centralCursor + 6)
    const flags = bytes.readUInt16LE(centralCursor + 8)
    const method = bytes.readUInt16LE(centralCursor + 10)
    const crc = bytes.readUInt32LE(centralCursor + 16)
    const compressedSize = bytes.readUInt32LE(centralCursor + 20)
    const expandedSize = bytes.readUInt32LE(centralCursor + 24)
    const nameLength = bytes.readUInt16LE(centralCursor + 28)
    const extraLength = bytes.readUInt16LE(centralCursor + 30)
    const entryCommentLength = bytes.readUInt16LE(centralCursor + 32)
    const diskStart = bytes.readUInt16LE(centralCursor + 34)
    const external = bytes.readUInt32LE(centralCursor + 38)
    const localOffset = bytes.readUInt32LE(centralCursor + 42)
    const entryEnd = centralCursor + 46 + nameLength + extraLength + entryCommentLength
    if (entryEnd > endOffset || nameLength === 0) throw zipError("a central-directory entry is truncated")
    if (diskStart !== 0) throw zipError("multi-disk ZIPs are unsupported")
    if (needed > 20) throw zipError("this ZIP feature is unsupported")
    if ((flags & 1) !== 0) throw zipError("encrypted entries are unsupported")
    const allowedFlags = ZIP_ALLOWED_FLAGS | (method === 8 ? ZIP_DEFLATE_OPTIONS : 0)
    if ((flags & ~allowedFlags) !== 0) throw zipError("this ZIP flag combination is unsupported")
    if (method !== 0 && method !== 8) throw zipError(`compression method ${method} is unsupported`)
    if (compressedSize === 0xffffffff || expandedSize === 0xffffffff || localOffset === 0xffffffff)
      throw zipError("ZIP64 entries are unsupported")
    if (zipExtraHas(bytes, centralCursor + 46 + nameLength, extraLength, ZIP64_EXTRA))
      throw zipError("ZIP64 entries are unsupported")
    if (method === 0 && compressedSize !== expandedSize) throw zipError("a stored entry has inconsistent sizes")

    const rawName = decodeZipName(bytes.subarray(centralCursor + 46, centralCursor + 46 + nameLength), flags)
    const unixPlatform = madeBy >>> 8
    const unixType = (external >>> 16) & 0xf000
    const dosType = external & 0xff
    const directory = rawName.endsWith("/")
    if (unixPlatform === 3 && unixType !== 0 && unixType !== 0x8000 && unixType !== 0x4000)
      throw zipError(`links and special entries are unsupported: ${rawName}`)
    if ((dosType & 0x08) !== 0) throw zipError(`special entries are unsupported: ${rawName}`)
    if ((!directory && (unixType === 0x4000 || (dosType & 0x10) !== 0)) || (directory && unixType === 0x8000))
      throw zipError(`directory metadata disagrees with its path: ${rawName}`)
    if (directory && (compressedSize !== 0 || expandedSize !== 0))
      throw zipError(`a directory carries file data: ${rawName}`)
    const safe = safeName(rawName, directory)
    const components = safe.name.split("/")
    const keyComponents = safe.key.split("/")
    for (let part = 0; part < components.length; part++) {
      const componentKey = keyComponents.slice(0, part + 1).join("/")
      const spelling = components[part]!
      const prior = componentSpellings.get(componentKey)
      if (prior !== undefined && prior !== spelling)
        throw zipError(`duplicate or case-colliding path component: ${rawName}`)
      componentSpellings.set(componentKey, spelling)
    }
    if (byKey.has(safe.key)) throw zipError(`duplicate or case-colliding path: ${rawName}`)
    for (const [prior, priorDirectory] of byKey) {
      if ((!priorDirectory && safe.key.startsWith(`${prior}/`)) || (!directory && prior.startsWith(`${safe.key}/`)))
        throw zipError(`a file and folder collide: ${rawName}`)
    }
    byKey.set(safe.key, directory)
    if (!directory) {
      if (expandedSize > FILE_CAP)
        throw zipError(`${rawName} is over the ${FILE_CAP / 1024 / 1024} MB per-file limit`)
      expandedTotal += expandedSize
      compressedTotal += compressedSize
      if (expandedTotal > EXPANDED_CAP)
        throw zipError(`it expands past the ${EXPANDED_CAP / 1024 / 1024} MB total limit`)
      if (compressedTotal > COMPRESSED_CAP) throw zipError("its compressed entries exceed the archive limit")
    }
    entries.push({
      name: safe.name,
      key: safe.key,
      directory,
      flags,
      method,
      crc,
      compressedSize,
      expandedSize,
      localOffset,
    })
    centralCursor = entryEnd
  }
  if (centralCursor !== endOffset) throw zipError("the central directory has trailing data")

  const ordered = [...entries].sort((a, b) => a.localOffset - b.localOffset)
  if (ordered[0]?.localOffset !== 0) throw zipError("prefixed or self-extracting ZIPs are unsupported")
  const decoded = new Map<string, Uint8Array>()
  for (let index = 0; index < ordered.length; index++) {
    const entry = ordered[index]!
    const offset = entry.localOffset
    if (index > 0 && ordered[index - 1]!.localOffset === offset) throw zipError("entries share a local header")
    if (offset + 30 > centralOffset || bytes.readUInt32LE(offset) !== ZIP_LOCAL)
      throw zipError(`the local header for ${entry.name} is malformed`)
    const flags = bytes.readUInt16LE(offset + 6)
    const method = bytes.readUInt16LE(offset + 8)
    const localCrc = bytes.readUInt32LE(offset + 14)
    const localCompressed = bytes.readUInt32LE(offset + 18)
    const localExpanded = bytes.readUInt32LE(offset + 22)
    const nameLength = bytes.readUInt16LE(offset + 26)
    const extraLength = bytes.readUInt16LE(offset + 28)
    const dataOffset = offset + 30 + nameLength + extraLength
    const dataEnd = dataOffset + entry.compressedSize
    const nextOffset = ordered[index + 1]?.localOffset ?? centralOffset
    if (dataEnd > nextOffset || dataOffset > centralOffset) throw zipError(`the data for ${entry.name} is truncated`)
    if (flags !== entry.flags || method !== entry.method) throw zipError(`headers disagree for ${entry.name}`)
    if (localCompressed === 0xffffffff || localExpanded === 0xffffffff) throw zipError("ZIP64 entries are unsupported")
    const localName = decodeZipName(bytes.subarray(offset + 30, offset + 30 + nameLength), flags)
    if (localName !== (entry.directory ? `${entry.name}/` : entry.name))
      throw zipError(`headers disagree on the path for ${entry.name}`)
    if (zipExtraHas(bytes, offset + 30 + nameLength, extraLength, ZIP64_EXTRA))
      throw zipError("ZIP64 entries are unsupported")
    if ((flags & ZIP_DESCRIPTOR) === 0) {
      if (localCrc !== entry.crc || localCompressed !== entry.compressedSize || localExpanded !== entry.expandedSize)
        throw zipError(`headers disagree on the size of ${entry.name}`)
      if (dataEnd !== nextOffset) throw zipError(`unexpected data follows ${entry.name}`)
    } else {
      let descriptor = dataEnd
      if (descriptor + 4 <= nextOffset && bytes.readUInt32LE(descriptor) === 0x08074b50) descriptor += 4
      if (descriptor + 12 !== nextOffset) throw zipError(`the data descriptor for ${entry.name} is malformed`)
      if (
        bytes.readUInt32LE(descriptor) !== entry.crc ||
        bytes.readUInt32LE(descriptor + 4) !== entry.compressedSize ||
        bytes.readUInt32LE(descriptor + 8) !== entry.expandedSize
      )
        throw zipError(`the data descriptor for ${entry.name} disagrees with its header`)
    }
    if (entry.directory) {
      decoded.set(entry.key, new Uint8Array())
      continue
    }
    const compressed = bytes.subarray(dataOffset, dataEnd)
    let content: Uint8Array
    try {
      content =
        entry.method === 0
          ? Uint8Array.from(compressed)
          : Uint8Array.from(inflateRawSync(compressed, { maxOutputLength: entry.expandedSize || 1 }))
    } catch {
      throw zipError(`${entry.name} could not be decompressed within its declared size`)
    }
    if (content.byteLength !== entry.expandedSize || crc32(content) !== entry.crc)
      throw zipError(`${entry.name} failed its size or checksum check`)
    decoded.set(entry.key, content)
  }
  return entries.map((entry) => ({
    name: entry.name,
    directory: entry.directory,
    bytes: decoded.get(entry.key) ?? new Uint8Array(),
  }))
}

const zipDate = (mtimeMs: number): { date: number; time: number } => {
  const date = new Date(mtimeMs)
  const year = Math.min(2107, Math.max(1980, date.getFullYear()))
  return {
    date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2),
  }
}

export interface Dated extends Entry {
  readonly mtimeMs: number
}

export const encode = (entries: readonly Dated[]): Uint8Array => {
  const local: Buffer[] = []
  const central: Buffer[] = []
  let localOffset = 0
  for (const entry of entries) {
    const name = Buffer.from(entry.directory ? `${entry.name}/` : entry.name, "utf8")
    const content = Buffer.from(entry.bytes)
    const deflated = entry.directory ? Buffer.alloc(0) : deflateRawSync(content)
    const compressed = !entry.directory && deflated.length < content.length ? deflated : content
    const method = compressed === content ? 0 : 8
    const crc = entry.directory ? 0 : crc32(content)
    const stamp = zipDate(entry.mtimeMs)
    const localHeader = Buffer.alloc(30)
    localHeader.writeUInt32LE(ZIP_LOCAL, 0)
    localHeader.writeUInt16LE(20, 4)
    localHeader.writeUInt16LE(ZIP_UTF8, 6)
    localHeader.writeUInt16LE(method, 8)
    localHeader.writeUInt16LE(stamp.time, 10)
    localHeader.writeUInt16LE(stamp.date, 12)
    localHeader.writeUInt32LE(crc, 14)
    localHeader.writeUInt32LE(compressed.length, 18)
    localHeader.writeUInt32LE(content.length, 22)
    localHeader.writeUInt16LE(name.length, 26)
    local.push(localHeader, name, compressed)

    const centralHeader = Buffer.alloc(46)
    centralHeader.writeUInt32LE(ZIP_CENTRAL, 0)
    centralHeader.writeUInt16LE((3 << 8) | 20, 4)
    centralHeader.writeUInt16LE(20, 6)
    centralHeader.writeUInt16LE(ZIP_UTF8, 8)
    centralHeader.writeUInt16LE(method, 10)
    centralHeader.writeUInt16LE(stamp.time, 12)
    centralHeader.writeUInt16LE(stamp.date, 14)
    centralHeader.writeUInt32LE(crc, 16)
    centralHeader.writeUInt32LE(compressed.length, 20)
    centralHeader.writeUInt32LE(content.length, 24)
    centralHeader.writeUInt16LE(name.length, 28)
    const unixMode = entry.directory ? 0o040755 : 0o100644
    centralHeader.writeUInt32LE((((unixMode << 16) >>> 0) | (entry.directory ? 0x10 : 0)) >>> 0, 38)
    centralHeader.writeUInt32LE(localOffset, 42)
    central.push(centralHeader, name)
    localOffset += localHeader.length + name.length + compressed.length
  }
  const centralSize = central.reduce((sum, chunk) => sum + chunk.length, 0)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(ZIP_END, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(centralSize, 12)
  end.writeUInt32LE(localOffset, 16)
  const archive = Buffer.concat([...local, ...central, end])
  if (archive.length > COMPRESSED_CAP)
    throw new Error(`That ZIP is over the ${COMPRESSED_CAP / 1024 / 1024} MB compressed limit`)
  return archive
}

