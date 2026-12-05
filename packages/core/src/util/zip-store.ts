export * as ZipStore from "./zip-store"

import fs from "node:fs/promises"
import { inflateRawSync } from "node:zlib"

export interface Entry {
  readonly name: string
  readonly method: number
  readonly compressedSize: number
  readonly size: number
  readonly headerOffset: number
}

const END_SIGNATURE = 0x06054b50
const CENTRAL_SIGNATURE = 0x02014b50
const LOCAL_SIGNATURE = 0x04034b50
const END_BYTES = 22
const COMMENT_MAX = 0xffff
const CENTRAL_BYTES = 46
const LOCAL_BYTES = 30
const STORED = 0
const DEFLATED = 8
const UNSIZED = 0xffffffff

export const MAX_ENTRIES = 4096

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let index = 0; index < 256; index++) {
    let value = index
    for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
    table[index] = value >>> 0
  }
  return table
})()

const crcUpdate = (running: number, bytes: Uint8Array): number => {
  let crc = running
  for (let index = 0; index < bytes.length; index++) crc = CRC_TABLE[(crc ^ bytes[index]!) & 0xff]! ^ (crc >>> 8)
  return crc
}

export const crc32 = (bytes: Uint8Array): number => (crcUpdate(0xffffffff, bytes) ^ 0xffffffff) >>> 0

const slice = async (handle: fs.FileHandle, offset: number, length: number): Promise<Buffer> => {
  const buffer = Buffer.alloc(length)
  const { bytesRead } = await handle.read(buffer, 0, length, offset)
  if (bytesRead !== length) throw new Error("The zip file is cut short.")
  return buffer
}

export const entries = async (file: string): Promise<readonly Entry[]> => {
  const handle = await fs.open(file, "r")
  try {
    const { size } = await handle.stat()
    if (size < END_BYTES) throw new Error("This is not a zip file.")
    const tailLength = Math.min(size, END_BYTES + COMMENT_MAX)
    const tail = await slice(handle, size - tailLength, tailLength)
    let end = -1
    for (let at = tail.length - END_BYTES; at >= 0; at--)
      if (tail.readUInt32LE(at) === END_SIGNATURE) {
        end = at
        break
      }
    if (end < 0) throw new Error("This is not a zip file.")
    const count = tail.readUInt16LE(end + 10)
    const directoryBytes = tail.readUInt32LE(end + 12)
    const directoryOffset = tail.readUInt32LE(end + 16)
    if (count === 0xffff || directoryBytes === UNSIZED || directoryOffset === UNSIZED)
      throw new Error("This zip file is larger than the 4 GB format this reader takes.")
    if (count > MAX_ENTRIES) throw new Error(`This zip file holds more than ${MAX_ENTRIES} files.`)
    if (directoryOffset + directoryBytes > size) throw new Error("The zip file is cut short.")
    const directory = await slice(handle, directoryOffset, directoryBytes)
    const found: Entry[] = []
    let at = 0
    for (let index = 0; index < count; index++) {
      if (at + CENTRAL_BYTES > directory.length || directory.readUInt32LE(at) !== CENTRAL_SIGNATURE)
        throw new Error("The zip file's list of files is damaged.")
      const nameLength = directory.readUInt16LE(at + 28)
      const extraLength = directory.readUInt16LE(at + 30)
      const commentLength = directory.readUInt16LE(at + 32)
      found.push({
        name: directory.toString("utf8", at + CENTRAL_BYTES, at + CENTRAL_BYTES + nameLength),
        method: directory.readUInt16LE(at + 10),
        compressedSize: directory.readUInt32LE(at + 20),
        size: directory.readUInt32LE(at + 24),
        headerOffset: directory.readUInt32LE(at + 42),
      })
      at += CENTRAL_BYTES + nameLength + extraLength + commentLength
    }
    return found
  } finally {
    await handle.close()
  }
}

export const read = async (file: string, entry: Entry, maxBytes: number): Promise<Uint8Array> => {
  if (entry.size > maxBytes || entry.compressedSize > maxBytes)
    throw new Error(`${entry.name} is larger than ${maxBytes} bytes.`)
  if (entry.method !== STORED && entry.method !== DEFLATED)
    throw new Error(`${entry.name} is packed in a way this reader does not take.`)
  const handle = await fs.open(file, "r")
  try {
    const header = await slice(handle, entry.headerOffset, LOCAL_BYTES)
    if (header.readUInt32LE(0) !== LOCAL_SIGNATURE) throw new Error("The zip file is damaged.")
    const dataOffset = entry.headerOffset + LOCAL_BYTES + header.readUInt16LE(26) + header.readUInt16LE(28)
    const packed = await slice(handle, dataOffset, entry.compressedSize)
    if (entry.method === STORED) return new Uint8Array(packed)
    const unpacked = inflateRawSync(packed, { maxOutputLength: maxBytes })
    if (unpacked.length !== entry.size) throw new Error(`${entry.name} is damaged.`)
    return new Uint8Array(unpacked)
  } finally {
    await handle.close()
  }
}

export const storedRange = async (file: string, entry: Entry): Promise<{ readonly start: number; readonly end: number }> => {
  if (entry.method !== STORED) throw new Error(`${entry.name} is compressed; only a stored entry can be read as a stream.`)
  const handle = await fs.open(file, "r")
  try {
    const header = await slice(handle, entry.headerOffset, LOCAL_BYTES)
    if (header.readUInt32LE(0) !== LOCAL_SIGNATURE) throw new Error("The zip file is damaged.")
    const start = entry.headerOffset + LOCAL_BYTES + header.readUInt16LE(26) + header.readUInt16LE(28)
    return { start, end: start + entry.size }
  } finally {
    await handle.close()
  }
}

export type Item =
  | { readonly name: string; readonly bytes: Uint8Array }
  | { readonly name: string; readonly chunks: AsyncIterable<Uint8Array> }

export const write = async (file: string, items: AsyncIterable<Item> | Iterable<Item>): Promise<number> => {
  const handle = await fs.open(file, "w")
  try {
    const central: Buffer[] = []
    let offset = 0
    let count = 0
    for await (const item of items) {
      const name = Buffer.from(item.name, "utf8")
      const local = Buffer.alloc(LOCAL_BYTES)
      local.writeUInt32LE(LOCAL_SIGNATURE, 0)
      local.writeUInt16LE(20, 4)
      local.writeUInt16LE(0x0800, 6)
      local.writeUInt16LE(STORED, 8)
      local.writeUInt16LE(name.length, 26)
      await handle.write(Buffer.concat([local, name]), 0, LOCAL_BYTES + name.length, offset)
      let running = 0xffffffff
      let size = 0
      const chunks = "bytes" in item ? [item.bytes] : item.chunks
      for await (const chunk of chunks) {
        if (offset + LOCAL_BYTES + name.length + size + chunk.length >= UNSIZED) throw new Error("The zip file would be larger than 4 GB.")
        running = crcUpdate(running, chunk)
        await handle.write(chunk, 0, chunk.length, offset + LOCAL_BYTES + name.length + size)
        size += chunk.length
      }
      const crc = (running ^ 0xffffffff) >>> 0
      const sizes = Buffer.alloc(12)
      sizes.writeUInt32LE(crc, 0)
      sizes.writeUInt32LE(size, 4)
      sizes.writeUInt32LE(size, 8)
      await handle.write(sizes, 0, 12, offset + 14)
      const record = Buffer.alloc(CENTRAL_BYTES)
      record.writeUInt32LE(CENTRAL_SIGNATURE, 0)
      record.writeUInt16LE(20, 4)
      record.writeUInt16LE(20, 6)
      record.writeUInt16LE(0x0800, 8)
      record.writeUInt16LE(STORED, 10)
      record.writeUInt32LE(crc, 16)
      record.writeUInt32LE(size, 20)
      record.writeUInt32LE(size, 24)
      record.writeUInt16LE(name.length, 28)
      record.writeUInt32LE(offset, 42)
      central.push(record, name)
      offset += LOCAL_BYTES + name.length + size
      count++
    }
    const directory = Buffer.concat(central)
    const end = Buffer.alloc(END_BYTES)
    end.writeUInt32LE(END_SIGNATURE, 0)
    end.writeUInt16LE(count, 8)
    end.writeUInt16LE(count, 10)
    end.writeUInt32LE(directory.length, 12)
    end.writeUInt32LE(offset, 16)
    const tail = Buffer.concat([directory, end])
    await handle.write(tail, 0, tail.length, offset)
    return count
  } finally {
    await handle.close()
  }
}
