import { spawn } from "node:child_process"
import { writeFileSync } from "node:fs"

const SELF_DESTRUCT_MS = 30_000

const self = process.argv[1]
const out = process.argv[2]
if (!self) process.exit(2)

const idle = setInterval(() => {}, 1_000)
setTimeout(() => {
  clearInterval(idle)
  process.exit(0)
}, SELF_DESTRUCT_MS)

if (out) {
  const grandchild = spawn(process.execPath, [self], { stdio: "ignore", detached: true })
  grandchild.unref()
  writeFileSync(out, JSON.stringify({ parent: process.pid, grandchild: grandchild.pid ?? null }))
}
