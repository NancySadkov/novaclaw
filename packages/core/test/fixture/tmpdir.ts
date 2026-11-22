import fsSync from "fs"
import fs from "fs/promises"
import { tmpdir as osTmpdir } from "os"
import path from "path"

const ROOT_PREFIX = "novaclaw-core-test-pid"

let root: string | undefined

function testRoot(): string {
  if (root !== undefined) return root
  reapAbandonedRoots()
  const directory = path.join(osTmpdir(), `${ROOT_PREFIX}${process.pid}`)
  fsSync.mkdirSync(directory, { recursive: true })
  root = directory
  return directory
}

export function reapAbandonedRoots(): void {
  let entries: string[]
  try {
    entries = fsSync.readdirSync(osTmpdir())
  } catch {
    return
  }
  for (const entry of entries) {
    if (!entry.startsWith(ROOT_PREFIX)) continue
    const pid = Number(entry.slice(ROOT_PREFIX.length))
    if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) continue
    try {
      process.kill(pid, 0)
      continue
    } catch (error) {
      if ((error as { code?: string } | undefined)?.code === "EPERM") continue
    }
    try {
      fsSync.rmSync(path.join(osTmpdir(), entry), { recursive: true, force: true })
    } catch {
      // Another process may be reaping the same root; losing the race is fine.
    }
  }
}

export const tmpdirPath = (name: string): string => path.join(testRoot(), name)

export const tmpdir = async () => {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(testRoot(), "t")))
  return {
    path: dir,
    async [Symbol.asyncDispose]() {
      await remove(dir)
    },
  }
}

async function remove(dir: string, retries = 30): Promise<void> {
  try {
    await fs.rm(dir, { recursive: true, force: true })
  } catch (error) {
    if (retries === 0 || !error || typeof error !== "object" || !("code" in error) || error.code !== "EBUSY")
      throw error
    Bun.gc(true)
    await Bun.sleep(100)
    return remove(dir, retries - 1)
  }
}
