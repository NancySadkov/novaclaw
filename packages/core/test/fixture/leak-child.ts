import { spawn } from "node:child_process"
import { writeFileSync } from "node:fs"

const LINGER_MS = 7_500

const out = process.argv[2]
if (!out) process.exit(2)

const grandchild = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
  stdio: "ignore",
  detached: true,
})
grandchild.unref()
writeFileSync(out, String(grandchild.pid))

setTimeout(() => process.exit(0), LINGER_MS)
