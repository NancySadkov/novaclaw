
export type WatchEventType = "create" | "update" | "delete" | "overflow"

export interface WatchEvent {
  readonly type: WatchEventType
  readonly path: string
}

export interface Watch {
  readonly poll: () => WatchEvent[]
  readonly close: () => void
}

export interface WatchOptions {
  readonly bufferBytes?: number
  readonly ignoreDirectories?: readonly string[]
}

const TYPES: Readonly<Record<number, WatchEventType>> = {
  1: "create",
  2: "update",
  3: "delete",
  4: "overflow",
}

export const decode = (buffer: Uint8Array, length: number): WatchEvent[] => {
  const events: WatchEvent[] = []
  const decoder = new TextDecoder()
  let index = 0
  while (index < length) {
    const type = TYPES[buffer[index]!]
    index += 1
    let end = index
    while (end < length && buffer[end] !== 0) end += 1
    const value = decoder.decode(buffer.subarray(index, end))
    index = end + 1
    if (type !== undefined) events.push({ type, path: value })
  }
  return events
}

export const ignored = (names: ReadonlySet<string>, root: string, full: string): boolean => {
  if (names.size === 0) return false
  if (full.length <= root.length + 1) return false
  for (const segment of full.slice(root.length + 1).split(/[/\\]/)) if (names.has(segment)) return true
  return false
}
