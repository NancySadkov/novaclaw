export * as InstanceJob from "./instance-job"


const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION = 9
const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000
const EXTENDED_LIMIT_SIZE = 144
const LIMIT_FLAGS_OFFSET = 16

export type Status = "adopted" | "unavailable" | "degraded"

let status: Status | undefined
let retained: unknown

export function current(): Status | undefined {
  return status
}

export async function adopt(): Promise<Status> {
  if (status !== undefined) return status
  if (process.platform !== "win32" || typeof Bun === "undefined") {
    status = "unavailable"
    return status
  }
  try {
    const { dlopen, ptr } = await import("bun:ffi")
    const library = dlopen("kernel32.dll", {
      CreateJobObjectW: { args: ["ptr", "ptr"], returns: "u64" },
      GetCurrentProcess: { args: [], returns: "u64" },
      CloseHandle: { args: ["u64"], returns: "i32" },
      SetInformationJobObject: { args: ["u64", "i32", "ptr", "u32"], returns: "i32" },
      QueryInformationJobObject: { args: ["u64", "i32", "ptr", "u32", "ptr"], returns: "i32" },
      AssignProcessToJobObject: { args: ["u64", "u64"], returns: "i32" },
    })
    const api = library.symbols

    const job = api.CreateJobObjectW(null, null)
    if (!job) {
      status = "degraded"
      return status
    }

    const limits = Buffer.alloc(EXTENDED_LIMIT_SIZE)
    limits.writeUInt32LE(JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, LIMIT_FLAGS_OFFSET)
    const configured = api.SetInformationJobObject(
      job,
      JOB_OBJECT_EXTENDED_LIMIT_INFORMATION,
      ptr(limits),
      limits.length,
    )
    if (!configured) {
      api.CloseHandle(job)
      status = "degraded"
      return status
    }

    const joined = api.AssignProcessToJobObject(job, api.GetCurrentProcess())
    if (!joined) {
      api.CloseHandle(job)
      status = "degraded"
      return status
    }

    const actual = Buffer.alloc(EXTENDED_LIMIT_SIZE)
    const queried = api.QueryInformationJobObject(
      job,
      JOB_OBJECT_EXTENDED_LIMIT_INFORMATION,
      ptr(actual),
      actual.length,
      null,
    )
    if (!queried || !(actual.readUInt32LE(LIMIT_FLAGS_OFFSET) & JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE)) {
      retained = { job, library }
      status = "degraded"
      return status
    }

    retained = { job, library }
    status = "adopted"
    return status
  } catch {
    status = "degraded"
    return status
  }
}
