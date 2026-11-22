export * as ProcessProbe from "./process-probe"

import { spawn } from "node:child_process"
import fs from "node:fs/promises"

export interface Reading {
  readonly at: number
  readonly cpuMs: number
  readonly readOps: number
  readonly writeOps: number
  readonly readBytes: number
  readonly writeBytes: number
  readonly privateBytes?: number
  readonly pageFaults?: number
  readonly hardFaults?: number
  readonly workingSetBytes?: number
  readonly threads: number
  readonly children?: readonly string[]
  readonly main: {
    readonly state: string
    readonly wait?: string
    readonly contextSwitches?: number
    readonly cpuMs: number
  }
}

const WINDOWS_TIMEOUT_MS = 6_000

const windowsScript = (pid: number) =>
  `$ErrorActionPreference='Stop';` +
  `$p=Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}';` +
  `$g=Get-Process -Id ${pid};` +
  `$t=$g.Threads|Sort-Object {try{$_.StartTime}catch{[DateTime]::MaxValue}}|Select-Object -First 1;` +
  `[pscustomobject]@{cpuMs=[int64]$g.TotalProcessorTime.TotalMilliseconds;` +
  `readOps=[int64]$p.ReadOperationCount;writeOps=[int64]$p.WriteOperationCount;` +
  `readBytes=[int64]$p.ReadTransferCount;writeBytes=[int64]$p.WriteTransferCount;` +
  `pageFaults=[int64]$p.PageFaults;privateBytes=[int64]$p.PrivatePageCount;workingSetBytes=[int64]$p.WorkingSetSize;` +
  `threads=$g.Threads.Count;state=[string]$t.ThreadState;` +
  `wait=$(if($t.ThreadState -eq 'Wait'){[string]$t.WaitReason}else{''});` +
  `mainCpuMs=[int64]$t.TotalProcessorTime.TotalMilliseconds;` +
  `children=@(Get-CimInstance Win32_Process -Filter 'ParentProcessId=${pid}'|ForEach-Object{[string]$_.Name+': '+[string]$_.CommandLine})}|ConvertTo-Json -Compress`

const WINDOWS_WAITS: Readonly<Record<string, string>> = {
  EventPairLow: "WrQueue (I/O completion wait)",
  Unknown: "Unknown (a newer kernel wait, e.g. WrAlertByThreadId)",
}

export const parseWindows = (text: string, at: number): Reading | undefined => {
  let found: Record<string, unknown>
  try {
    found = JSON.parse(text.trim()) as Record<string, unknown>
  } catch {
    return undefined
  }
  const number = (key: string) => (typeof found[key] === "number" ? (found[key] as number) : 0)
  const state = String(found.state ?? "")
  const wait = String(found.wait ?? "")
  return {
    at,
    cpuMs: number("cpuMs"),
    readOps: number("readOps"),
    writeOps: number("writeOps"),
    readBytes: number("readBytes"),
    writeBytes: number("writeBytes"),
    pageFaults: number("pageFaults"),
    privateBytes: number("privateBytes"),
    workingSetBytes: number("workingSetBytes"),
    threads: number("threads"),
    ...(Array.isArray(found.children) && found.children.length > 0
      ? { children: found.children.map((child) => String(child).slice(0, 300)) }
      : {}),
    main: {
      state: state === "Wait" ? "waiting" : state.toLowerCase(),
      ...(wait === "" ? {} : { wait: WINDOWS_WAITS[wait] ?? wait }),
      cpuMs: number("mainCpuMs"),
    },
  }
}

const readWindows = (pid: number): Promise<Reading | undefined> =>
  new Promise((resolve) => {
    let stdout = ""
    let settled = false
    const finish = (reading: Reading | undefined) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(reading)
    }
    const child = spawn("powershell", ["-NoProfile", "-NonInteractive", "-Command", windowsScript(pid)], {
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    })
    const timer = setTimeout(() => {
      child.kill()
      finish(undefined)
    }, WINDOWS_TIMEOUT_MS)
    timer.unref?.()
    child.stdout.setEncoding("utf8")
    child.stdout.on("data", (chunk: string) => (stdout += chunk))
    child.on("error", () => finish(undefined))
    child.on("close", () => finish(parseWindows(stdout, Date.now())))
  })

export const parseLinux = (stat: string, io: string | undefined, wchan: string | undefined, at: number): Reading | undefined => {
  const close = stat.lastIndexOf(")")
  if (close < 0) return undefined
  const fields = stat.slice(close + 2).split(" ")
  const ticks = 100
  const cpuMs = ((Number(fields[11]) + Number(fields[12])) * 1000) / ticks
  const field = (name: string) => Number(new RegExp(`^${name}:\\s+(\\d+)$`, "m").exec(io ?? "")?.[1] ?? 0)
  return {
    at,
    cpuMs,
    pageFaults: Number(fields[9]),
    readOps: field("syscr"),
    writeOps: field("syscw"),
    readBytes: field("rchar"),
    writeBytes: field("wchar"),
    threads: Number(fields[17]),
    main: {
      state: fields[0] ?? "?",
      ...(wchan === undefined || wchan === "0" ? {} : { wait: wchan }),
      cpuMs,
    },
  }
}

const readText = (file: string) => fs.readFile(file, "utf8").catch(() => undefined)

const readLinux = async (pid: number): Promise<Reading | undefined> => {
  const [stat, io, wchan] = await Promise.all([
    readText(`/proc/${pid}/stat`),
    readText(`/proc/${pid}/io`),
    readText(`/proc/${pid}/wchan`),
  ])
  if (stat === undefined) return undefined
  return parseLinux(stat, io, wchan?.trim(), Date.now())
}

export const read = async (pid: number, platform: string = process.platform): Promise<Reading | undefined> => {
  try {
    if (platform === "win32") return await readWindows(pid)
    if (platform === "linux") return await readLinux(pid)
  } catch {
    return undefined
  }
  return undefined
}

export const describe = (before: Reading | undefined, after: Reading | undefined): string => {
  if (after === undefined) return "the worker process could not be read from outside"
  const main = `main thread ${after.main.state}${after.main.wait === undefined ? "" : ` (${after.main.wait})`}`
  if (before === undefined) return `${main}; ${after.cpuMs} ms CPU in all`
  const seconds = Math.max(1, Math.round((after.at - before.at) / 1_000))
  const switches =
    before.main.contextSwitches === undefined || after.main.contextSwitches === undefined
      ? ""
      : `, main thread woke ${after.main.contextSwitches - before.main.contextSwitches} times`
  const faults =
    before.hardFaults === undefined || after.hardFaults === undefined
      ? ""
      : `, ${after.hardFaults - before.hardFaults} hard page faults`
  return (
    `over the last ${seconds} s: ${after.cpuMs - before.cpuMs} ms CPU${switches}${faults}, ` +
    `${after.readOps - before.readOps} reads (${after.readBytes - before.readBytes} bytes), ` +
    `${after.writeOps - before.writeOps} writes (${after.writeBytes - before.writeBytes} bytes); ${main}` +
    (after.children === undefined ? "; no child processes" : `; child processes: ${after.children.join(" | ")}`)
  )
}
