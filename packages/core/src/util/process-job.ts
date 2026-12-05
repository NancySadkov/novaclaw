export * as ProcessJob from "./process-job"

const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION = 9
const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000
const JOB_OBJECT_LIMIT_BREAKAWAY_OK = 0x800
const JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK = 0x1000
const EXTENDED_LIMIT_SIZE = 144
const LIMIT_FLAGS_OFFSET = 16
const PROCESS_TERMINATE = 0x0001
const PROCESS_SET_QUOTA = 0x0100
const TERMINATED_EXIT_CODE = 1

export type Status = "adopted" | "unavailable" | "degraded"

export interface Contained {
  readonly terminate: () => void
  readonly close: () => void
}

const symbols = {
  CreateJobObjectW: { args: ["ptr", "ptr"], returns: "u64" },
  GetCurrentProcess: { args: [], returns: "u64" },
  OpenProcess: { args: ["u32", "i32", "u32"], returns: "u64" },
  CloseHandle: { args: ["u64"], returns: "i32" },
  SetInformationJobObject: { args: ["u64", "i32", "ptr", "u32"], returns: "i32" },
  QueryInformationJobObject: { args: ["u64", "i32", "ptr", "u32", "ptr"], returns: "i32" },
  AssignProcessToJobObject: { args: ["u64", "u64"], returns: "i32" },
  TerminateJobObject: { args: ["u64", "u32"], returns: "i32" },
} as const

type Handle = number | bigint

interface Kernel {
  readonly api: {
    CreateJobObjectW: (attributes: null, name: null) => Handle
    GetCurrentProcess: () => Handle
    OpenProcess: (access: number, inherit: number, pid: number) => Handle
    CloseHandle: (handle: Handle) => number
    SetInformationJobObject: (job: Handle, kind: number, info: unknown, size: number) => number
    QueryInformationJobObject: (job: Handle, kind: number, info: unknown, size: number, returned: null) => number
    AssignProcessToJobObject: (job: Handle, process: Handle) => number
    TerminateJobObject: (job: Handle, exitCode: number) => number
  }
  readonly pointer: (buffer: Buffer) => unknown
  readonly library: unknown
}

let kernel: Kernel | null | undefined

function loadKernel(): Kernel | undefined {
  if (kernel !== undefined) return kernel ?? undefined
  kernel = null
  if (process.platform !== "win32" || typeof Bun === "undefined") return undefined
  try {
    const ffi = require("bun:ffi") as typeof import("bun:ffi")
    const library = ffi.dlopen("kernel32.dll", symbols)
    kernel = { api: library.symbols as unknown as Kernel["api"], pointer: (buffer) => ffi.ptr(buffer), library }
  } catch {
    kernel = null
  }
  return kernel ?? undefined
}

function configure(api: Kernel["api"], pointer: Kernel["pointer"], job: Handle, flags: number): boolean {
  const limits = Buffer.alloc(EXTENDED_LIMIT_SIZE)
  limits.writeUInt32LE(flags, LIMIT_FLAGS_OFFSET)
  if (!api.SetInformationJobObject(job, JOB_OBJECT_EXTENDED_LIMIT_INFORMATION, pointer(limits), limits.length))
    return false
  const actual = Buffer.alloc(EXTENDED_LIMIT_SIZE)
  if (!api.QueryInformationJobObject(job, JOB_OBJECT_EXTENDED_LIMIT_INFORMATION, pointer(actual), actual.length, null))
    return false
  const applied = actual.readUInt32LE(LIMIT_FLAGS_OFFSET)
  const breakaway = JOB_OBJECT_LIMIT_BREAKAWAY_OK | JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK
  return (applied & flags) === flags && (applied & breakaway) === 0
}

let status: Status | undefined
const retainedJobs: Handle[] = []

export function current(): Status | undefined {
  return status
}

export function adopt(): Status {
  if (status !== undefined) return status
  const loaded = loadKernel()
  if (!loaded) {
    status = process.platform === "win32" ? "degraded" : "unavailable"
    return status
  }
  const { api, pointer } = loaded
  try {
    const job = api.CreateJobObjectW(null, null)
    if (!job) return (status = "degraded")
    const joined =
      configure(api, pointer, job, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE) &&
      !!api.AssignProcessToJobObject(job, api.GetCurrentProcess())
    if (!joined) {
      api.CloseHandle(job)
      return (status = "degraded")
    }
    retainedJobs.push(job)
    return (status = "adopted")
  } catch {
    return (status = "degraded")
  }
}

export function contain(pid: number): Contained | undefined {
  const loaded = loadKernel()
  if (!loaded) return undefined
  const { api, pointer } = loaded
  try {
    const job = api.CreateJobObjectW(null, null)
    if (!job) return undefined
    const target = api.OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid)
    const assigned = !!target && configure(api, pointer, job, 0) && !!api.AssignProcessToJobObject(job, target)
    if (target) api.CloseHandle(target)
    if (!assigned) {
      api.CloseHandle(job)
      return undefined
    }
    let open = true
    return {
      terminate: () => {
        if (open) api.TerminateJobObject(job, TERMINATED_EXIT_CODE)
      },
      close: () => {
        if (!open) return
        open = false
        api.CloseHandle(job)
      },
    }
  } catch {
    return undefined
  }
}
