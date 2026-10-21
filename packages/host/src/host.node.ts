export * as Host from "./host.node"


import fs from "node:fs"
import path from "node:path"
import { ignored, type Watch, type WatchEvent, type WatchOptions } from "./wire"

export type { Watch, WatchEvent, WatchEventType, WatchOptions } from "./wire"
export { decode } from "./wire"

export const ABI_VERSION = 2

export const available = (): boolean => true

const classify = (event: string, full: string): WatchEvent["type"] => {
  if (event === "change") return "update"
  return fs.existsSync(full) ? "create" : "delete"
}

export const watch = (directory: string, options?: WatchOptions): Watch => {
  const root = path.resolve(directory).replace(/[/\\]+$/, "")
  const names = new Set(options?.ignoreDirectories ?? [])
  const limit = 8192
  let queue: WatchEvent[] = []
  let closed = false

  const watcher = fs.watch(
    root,
    { recursive: true, persistent: false },
    (event, filename) => {
      if (closed || filename === null) return
      const full = path.join(root, filename.toString())
      if (ignored(names, root, full)) return
      if (queue.length >= limit) queue.shift()
      queue.push({ type: classify(event, full), path: full })
    },
  )
  watcher.on("error", () => {})

  return {
    poll: () => {
      if (closed) return []
      const drained = queue
      queue = []
      return drained
    },
    close: () => {
      if (closed) return
      closed = true
      queue = []
      watcher.close()
    },
  }
}
