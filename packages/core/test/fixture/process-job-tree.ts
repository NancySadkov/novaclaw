import { writeFileSync } from "node:fs"
import { ProcessJob } from "../../src/util/process-job"

const [mode, pidFile] = process.argv.slice(2)
if (mode === "adopt") ProcessJob.adopt()

const grandchild = Bun.spawn([process.execPath, "-e", "setInterval(() => {}, 1000)"], {
  stdio: ["ignore", "ignore", "ignore"],
  detached: true,
})
writeFileSync(pidFile!, String(grandchild.pid))
if (mode === "orphan") process.exit(0)
setInterval(() => {}, 1000)
