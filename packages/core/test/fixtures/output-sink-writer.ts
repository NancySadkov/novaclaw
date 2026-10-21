import fs from "node:fs"
import { OutputSink } from "../../src/util/output-sink"

const [mode, tickFile] = process.argv.slice(2) as ["direct" | "sink", string]
const sink = mode === "sink" ? OutputSink.toDescriptor(2) : undefined
const chunk = "x".repeat(64 * 1024) + "\n"
setInterval(() => fs.appendFileSync(tickFile, `${Date.now()}\n`), 200)
setInterval(() => (sink ? sink.write(chunk) : process.stderr.write(chunk)), 10)
