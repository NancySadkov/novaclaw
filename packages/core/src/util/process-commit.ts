export * as ProcessCommit from "./process-commit"

import { spawn } from "node:child_process"
import fs from "node:fs"


export type Metric = "commit" | "rss"

export interface Reading {
  readonly pid: number
  readonly bytes: number
}

export interface Sample {
  readonly readings: ReadonlyArray<Reading>
  readonly metric: Metric
  readonly unavailable?: string | undefined
}

const TIMEOUT_MS = 5_000

export const parseLines = (text: string): ReadonlyArray<Reading> => {
  const readings: Reading[] = []
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*(\d+)\s+(\d+)\s*$/.exec(line)
    if (!match) continue
    const pid = Number(match[1])
    const bytes = Number(match[2])
    if (Number.isSafeInteger(pid) && pid > 0 && Number.isFinite(bytes) && bytes >= 0) readings.push({ pid, bytes })
  }
  return readings
}

export const parseProcStatus = (text: string): number | undefined => {
  const match = /^VmRSS:\s+(\d+)\s+kB$/m.exec(text)
  const kib = Number(match?.[1])
  return Number.isFinite(kib) && kib >= 0 ? kib * 1024 : undefined
}

const metricFor = (platform: string): Metric => (platform === "win32" ? "commit" : "rss")

const readLinux = (pids: ReadonlyArray<number>): Sample => {
  const readings: Reading[] = []
  for (const pid of pids) {
    let text: string
    try {
      text = fs.readFileSync(`/proc/${pid}/status`, "utf8")
    } catch {
      continue
    }
    const bytes = parseProcStatus(text)
    if (bytes !== undefined) readings.push({ pid, bytes })
  }
  return { readings, metric: "rss" }
}

const readWindows = (pids: ReadonlyArray<number>): Promise<Sample> =>
  new Promise((resolve) => {
    let stdout = ""
    let settled = false
    const finish = (value: Sample) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(value)
    }
    const script =
      `Get-Process -Id ${pids.join(",")} -ErrorAction SilentlyContinue | ` +
      `ForEach-Object { "$($_.Id) $($_.PagedMemorySize64)" }`
    const child = spawn("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], {
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    })
    const timer = setTimeout(() => {
      child.kill()
      finish({ readings: [], metric: "commit", unavailable: "the memory sample did not answer within 5 seconds" })
    }, TIMEOUT_MS)
    timer.unref?.()
    child.stdout.setEncoding("utf8")
    child.stdout.on("data", (chunk: string) => (stdout += chunk))
    child.on("error", () =>
      finish({ readings: [], metric: "commit", unavailable: "the memory sample could not be taken" }),
    )
    child.on("close", () => finish({ readings: parseLines(stdout), metric: "commit" }))
  })

export const sample = (pids: ReadonlyArray<number>, platform: string = process.platform): Promise<Sample> => {
  const wanted = [...new Set(pids)].filter((pid) => Number.isSafeInteger(pid) && pid > 0)
  if (wanted.length === 0) return Promise.resolve({ readings: [], metric: metricFor(platform) })
  if (platform === "linux") return Promise.resolve(readLinux(wanted))
  if (platform === "win32") return readWindows(wanted)
  return Promise.resolve({
    readings: [],
    metric: metricFor(platform),
    unavailable: `worker memory is not measured on ${platform}`,
  })
}

export const read = async (
  pid: number,
  platform: string = process.platform,
): Promise<{ readonly bytes: number; readonly metric: Metric } | undefined> => {
  const result = await sample([pid], platform)
  if (result.unavailable !== undefined) return undefined
  const found = result.readings.find((reading) => reading.pid === pid)
  return found === undefined ? undefined : { bytes: found.bytes, metric: result.metric }
}
