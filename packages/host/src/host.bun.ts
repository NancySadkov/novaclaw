export * as Host from "./host.bun"


import { dlopen, FFIType, ptr, suffix, type Pointer } from "bun:ffi"
import path from "node:path"
import { decode, type Watch, type WatchOptions } from "./wire"

export type { Watch, WatchEvent, WatchEventType, WatchOptions } from "./wire"
export { decode } from "./wire"

export const ABI_VERSION = 2

const candidates = (): string[] => {
  const file = `host.${suffix}`
  const override = process.env["NOVACLAW_HOST_LIB"]
  if (override) return [override]
  const found: string[] = []
  try {
    found.push(path.join(path.dirname(process.execPath), file))
  } catch {
    /* no execPath — an embedding we do not need to serve */
  }
  const resources = (process as { resourcesPath?: string }).resourcesPath
  if (resources) found.push(path.join(resources, "host", file))
  try {
    found.push(path.join(path.dirname(Bun.fileURLToPath(import.meta.url)), "..", "build", file))
  } catch {
    /* a virtual module URL inside a compiled binary — the paths above are the real ones there */
  }
  return found
}

const symbols = {
  host_abi_version: { args: [], returns: FFIType.i32 },
  host_watch_open: {
    args: [FFIType.cstring, FFIType.ptr, FFIType.i32, FFIType.ptr, FFIType.i32],
    returns: FFIType.ptr,
  },
  host_watch_poll: { args: [FFIType.ptr, FFIType.ptr, FFIType.i32, FFIType.ptr, FFIType.i32], returns: FFIType.i32 },
  host_watch_close: { args: [FFIType.ptr], returns: FFIType.void },
} as const

let library: ReturnType<typeof dlopen<typeof symbols>> | undefined

const open = () => {
  if (library) return library
  const tried = candidates()
  let target = tried[0]!
  let opened: ReturnType<typeof dlopen<typeof symbols>> | undefined
  for (const candidate of tried) {
    try {
      opened = dlopen(candidate, symbols)
      target = candidate
      break
    } catch (cause) {
      if (candidate === tried.at(-1)) throw new Error(`host: could not load ${candidate}: ${cause}`)
    }
  }
  if (!opened) throw new Error(`host: no library found; looked in ${tried.join(", ")}`)
  const found = opened.symbols.host_abi_version()
  if (found !== ABI_VERSION) {
    opened.close()
    throw new Error(
      `host: ABI mismatch — ${target} reports version ${found}, this build expects ${ABI_VERSION}. ` +
        `Rebuild it with \`bun run packages/host/build.ts\`.`,
    )
  }
  library = opened
  return library
}

export const available = (): boolean => {
  try {
    open()
    return true
  } catch {
    return false
  }
}

const readError = (buffer: Uint8Array) => {
  const end = buffer.indexOf(0)
  return new TextDecoder().decode(buffer.subarray(0, end === -1 ? buffer.length : end))
}



export const watch = (directory: string, options?: WatchOptions): Watch => {
  const lib = open()
  const error = new Uint8Array(512)
  const names = (options?.ignoreDirectories ?? []).map((name) => Buffer.from(`${name}\0`, "utf8"))
  const table = new BigUint64Array(Math.max(1, names.length))
  names.forEach((buffer, index) => {
    table[index] = BigInt(ptr(buffer))
  })
  const handle = lib.symbols.host_watch_open(
    Buffer.from(`${directory}\0`, "utf8"),
    names.length === 0 ? null : ptr(table),
    names.length,
    ptr(error),
    error.length,
  )
  if (handle === null) throw new Error(`host: could not watch ${directory}: ${readError(error) || "unknown reason"}`)

  const buffer = new Uint8Array(options?.bufferBytes ?? 64 * 1024)
  let closed = false

  return {
    poll: () => {
      if (closed) return []
      const written = lib.symbols.host_watch_poll(handle, ptr(buffer), buffer.length, ptr(error), error.length)
      if (written < 0) throw new Error(`host: watch poll failed: ${readError(error) || "unknown reason"}`)
      return decode(buffer, written)
    },
    close: () => {
      if (closed) return
      closed = true
      lib.symbols.host_watch_close(handle as Pointer)
    },
  }
}
