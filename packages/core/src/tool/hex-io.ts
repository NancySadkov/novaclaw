export * as HexIo from "./hex-io"

import fs from "node:fs/promises"

export const MAX_HEX_BYTES = 8_192
export const DEFAULT_HEX_BYTES = 1_024

export interface HexWindow {
  readonly bytes: Uint8Array
  readonly size: number
}

export async function readWindow(path: string, offset: number, length: number): Promise<HexWindow> {
  const handle = await fs.open(path, "r")
  try {
    const stat = await handle.stat()
    if (offset > stat.size) throw new Error(`Offset ${offset} is beyond the end of the file (${stat.size} bytes)`)
    const want = Math.min(length, stat.size - offset)
    const buffer = Buffer.alloc(want)
    let done = 0
    while (done < want) {
      const { bytesRead } = await handle.read(buffer, done, want - done, offset + done)
      if (bytesRead === 0) break
      done += bytesRead
    }
    return { bytes: new Uint8Array(buffer.buffer, buffer.byteOffset, done), size: stat.size }
  } finally {
    await handle.close()
  }
}

export interface PatchResult {
  readonly bytesWritten: number
  readonly size: number
  readonly created: boolean
}

export async function writePatch(path: string, offset: number, bytes: Uint8Array): Promise<PatchResult> {
  let created = false
  let handle: fs.FileHandle
  try {
    handle = await fs.open(path, "r+")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
    if (offset !== 0) throw new Error(`File does not exist — write-hex can only create a new file at offset 0`)
    handle = await fs.open(path, "w+")
    created = true
  }
  try {
    const stat = await handle.stat()
    if (offset > stat.size)
      throw new Error(
        `Offset ${offset} is past the end of the file (${stat.size} bytes) — appending starts AT the size`,
      )
    let done = 0
    while (done < bytes.length) {
      const { bytesWritten } = await handle.write(
        Buffer.from(bytes.buffer, bytes.byteOffset + done, bytes.length - done),
        0,
        bytes.length - done,
        offset + done,
      )
      done += bytesWritten
    }
    const after = await handle.stat()
    return { bytesWritten: done, size: after.size, created }
  } finally {
    await handle.close()
  }
}
