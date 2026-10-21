import { join } from "node:path"
import type { StartupNotice } from "./boot"

export type LogDirectory =
  | { readonly kind: "ready"; readonly root: string; readonly run: string }
  /** The preferred directory refused; a later candidate took the write. Logs still land. */
  | {
      readonly kind: "fallback"
      readonly root: string
      readonly run: string
      readonly preferred: string
      readonly reason: string
    }
  /** Nothing was writable. The file transport must be switched OFF rather than aimed at the cwd. */
  | { readonly kind: "unavailable"; readonly attempted: readonly string[]; readonly reason: string }

export function resolveLogDirectory(
  candidates: readonly string[],
  stamp: string,
  mkdir: (dir: string) => void,
): LogDirectory {
  const refusals: string[] = []

  for (const root of candidates) {
    const run = join(root, stamp)
    try {
      mkdir(run)
    } catch (error) {
      refusals.push(describeError(error))
      continue
    }
    if (refusals.length === 0) return { kind: "ready", root, run }
    return { kind: "fallback", root, run, preferred: candidates[0] ?? root, reason: refusals[0] }
  }

  return {
    kind: "unavailable",
    attempted: [...candidates],
    reason: refusals[0] ?? "no log directory was offered",
  }
}

export function describeLogDirectory(result: LogDirectory):
  | {
      readonly level: "warn" | "error"
      readonly message: string
      readonly meta: Record<string, unknown>
    }
  | undefined {
  if (result.kind === "ready") return undefined
  if (result.kind === "fallback")
    return {
      level: "warn",
      message: "log directory unwritable — using a fallback",
      meta: { preferred: result.preferred, using: result.run, reason: result.reason },
    }
  return {
    level: "error",
    message: "no writable log directory — file logging is off for this run",
    meta: { attempted: result.attempted, reason: result.reason },
  }
}

export function logDirectoryNotice(result: LogDirectory): StartupNotice | undefined {
  if (result.kind !== "unavailable") return undefined
  return {
    code: "logging.directory.unavailable",
    summary: "NovaClaw could not write to its profile folder, so it cannot save logs this run.",
    detail: [
      `Tried: ${result.attempted.join(", ") || "<no candidate>"}`,
      `Reason: ${result.reason}`,
      "NovaClaw will keep running, but if something goes wrong there will be nothing to send us.",
      "Check that the folder exists and that your account is allowed to write to it.",
    ].join("\n"),
  }
}

function describeError(error: unknown) {
  if (error instanceof Error) {
    const code = (error as NodeJS.ErrnoException).code
    return code ? `${code}: ${error.message}` : error.message
  }
  return String(error)
}
