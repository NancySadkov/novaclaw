import { Directory } from "@novaclaw/core/util/directory"
import fs from "node:fs"
import path from "path"
import { writeHeapSnapshot } from "node:v8"
import { Flag } from "@novaclaw/core/flag/flag"
import { Global } from "@novaclaw/core/global"
const MINUTE = 60_000
const LIMIT = 2 * 1024 * 1024 * 1024

export const directory = () => path.join(Global.Path.data, "diagnostics")

export const KEEP = 2

export function prune(home: string, keep = KEEP): void {
  try {
    const found = fs
      .readdirSync(home)
      .filter((entry) => entry.endsWith(".heapsnapshot"))
      .map((entry) => {
        const file = path.join(home, entry)
        try {
          return { file, at: fs.statSync(file).mtimeMs }
        } catch {
          return undefined
        }
      })
      .filter((entry): entry is { file: string; at: number } => entry !== undefined)
      .sort((a, b) => a.at - b.at)
    for (const entry of found.slice(0, Math.max(0, found.length - keep)))
      try {
        fs.rmSync(entry.file, { force: true })
      } catch {
        continue
      }
  } catch {
    /* an unreadable diagnostics directory is not a reason to skip the snapshot */
  }
}

let timer: Timer | undefined
let lock = false
let armed = true

export function start() {
  if (!Flag.NOVACLAW_AUTO_HEAP_SNAPSHOT) return
  if (timer) return

  const run = async () => {
    if (lock) return

    const stat = process.memoryUsage()
    if (stat.rss <= LIMIT) {
      armed = true
      return
    }
    if (!armed) return

    lock = true
    armed = false
    const home = directory()
    const file = path.join(home, `heap-${process.pid}-${new Date().toISOString().replace(/[:.]/g, "")}.heapsnapshot`)
    await Promise.resolve()
      .then(() => {
        Directory.ensureSync(home)
        prune(home, KEEP - 1)
        writeHeapSnapshot(file)
      })
      .catch(() => {})

    lock = false
  }

  timer = setInterval(() => {
    void run()
  }, MINUTE)
  timer.unref?.()
}

export * as Heap from "./heap"
