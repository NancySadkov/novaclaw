#!/usr/bin/env bun
import { enforce } from "./lib/heavy-guard"
import { BUILD_MEMORY_LIMIT_BYTES, buildMemoryBoundary } from "./lib/build-memory"

const flag = process.argv.indexOf("--min-commit-gb")
const gb = flag >= 0 ? Number(process.argv[flag + 1]) : undefined
if (flag >= 0 && !Number.isFinite(gb)) {
  console.error("--min-commit-gb needs a number of gigabytes")
  process.exit(2)
}

const bounded = process.argv.includes("--bounded-build")
if (bounded) await buildMemoryBoundary()

enforce(process.argv[2] ?? "this job", process.argv, {
  ...(gb === undefined ? {} : { minimumCommitBytes: gb * 1024 ** 3 }),
  ...(bounded ? { requireMeasurement: true, committedReservationBytes: BUILD_MEMORY_LIMIT_BYTES } : {}),
})
