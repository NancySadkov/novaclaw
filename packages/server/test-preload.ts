import fs from "fs"
import os from "os"
import path from "path"

const TEST_HOME_ROOT = path.join(os.tmpdir(), "novaclaw-test-home-server")
process.env.NOVACLAW_DB = ":memory:"
process.env.NOVACLAW_HOME = path.join(TEST_HOME_ROOT, String(process.pid))

try {
  for (const entry of fs.readdirSync(TEST_HOME_ROOT)) {
    const pid = Number(entry)
    if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) continue
    try {
      process.kill(pid, 0)
      continue
    } catch (error) {
      if ((error as { code?: string } | undefined)?.code === "EPERM") continue
    }
    try {
      fs.rmSync(path.join(TEST_HOME_ROOT, entry), { recursive: true, force: true })
    } catch {
      // Another process may be reaping the same home; losing the race is fine.
    }
  }
} catch {
  // The root may not exist yet on a first run — nothing to reap.
}
