export * as JhProcessRunner from "./process-runner"


import { Effect } from "effect"
import { spawn } from "node:child_process"
import type { ChildProcess } from "node:child_process"
import { killTree } from "../util/kill-tree"
import { OwnedProcesses } from "../util/owned-processes"
import { ProcessJob } from "../util/process-job"

export interface RunResult {
  readonly exitCode: number | undefined
  readonly output: string
  readonly timedOut: boolean
}

export interface Runner {
  readonly run: (input: { command: string; cwd: string; timeoutMs: number }) => Effect.Effect<RunResult>
}

export interface SpawnPlan {
  readonly denied?: string
  readonly file?: string
  readonly args?: readonly string[]
  readonly shell?: string
  readonly command?: string
  readonly env?: Record<string, string>
  readonly inherit?: boolean
}

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e))

const hasExited = (child: ChildProcess) => () => child.exitCode !== null || child.signalCode !== null

function envOption(plan: SpawnPlan): { env?: NodeJS.ProcessEnv } {
  if (plan.inherit === false) return { env: plan.env ?? {} }
  if (plan.env === undefined) return {}
  return { env: { ...process.env, ...plan.env } }
}

function runOnce(
  input: { command: string; cwd: string; timeoutMs: number },
  plan: SpawnPlan,
  maxBytes: number,
): Promise<RunResult> {
  return new Promise<RunResult>((resolve) => {
    if (plan.denied !== undefined) {
      resolve({ exitCode: undefined, output: plan.denied, timedOut: false })
      return
    }
    let output = ""
    let capped = false
    let timedOut = false
    let done = false
    let killTimer: ReturnType<typeof setTimeout> | undefined
    let giveUp: ReturnType<typeof setTimeout> | undefined

    const finish = (r: RunResult) => {
      if (done) return
      done = true
      if (killTimer) clearTimeout(killTimer)
      if (giveUp) clearTimeout(giveUp)
      releaseOwned()
      contained?.terminate()
      contained?.close()
      resolve(r)
    }

    let child: ChildProcess
    let releaseOwned: () => void = () => undefined
    let contained: ProcessJob.Contained | undefined
    try {
      const base = {
        cwd: input.cwd,
        stdio: ["ignore", "pipe", "pipe"] as Array<"ignore" | "pipe">,
        detached: process.platform !== "win32",
        windowsHide: process.platform === "win32",
        ...envOption(plan),
      }
      child =
        plan.file !== undefined
          ? spawn(plan.file, [...(plan.args ?? [])], base)
          : spawn(plan.command ?? input.command, [], { ...base, shell: plan.shell ?? defaultShell() })
      releaseOwned = OwnedProcesses.register(child)
      if (child.pid !== undefined) contained = ProcessJob.contain(child.pid)
    } catch (e) {
      finish({ exitCode: undefined, output: messageOf(e), timedOut: false })
      return
    }

    const append = (buf: Buffer) => {
      if (capped) return
      const s = buf.toString("utf8")
      const held = Buffer.byteLength(output, "utf8")
      if (held + Buffer.byteLength(s, "utf8") > maxBytes) {
        let room = Math.max(0, maxBytes - held)
        let cut = s
        while (cut.length > 0 && Buffer.byteLength(cut, "utf8") > room) cut = cut.slice(0, -1)
        output += cut + "…[truncated]"
        capped = true
      } else {
        output += s
      }
    }
    child.stdout?.on("data", append)
    child.stderr?.on("data", append)

    killTimer = setTimeout(() => {
      timedOut = true
      contained?.terminate()
      void killTree(child, { exited: hasExited(child) })
      giveUp = setTimeout(() => finish({ exitCode: undefined, output, timedOut: true }), 3_000)
    }, input.timeoutMs)

    child.on("error", (e) => finish({ exitCode: undefined, output: output + messageOf(e), timedOut }))
    child.on("close", (code) => finish({ exitCode: timedOut ? undefined : (code ?? undefined), output, timedOut }))
  })
}

const defaultShell = (): string => (process.platform === "win32" ? (process.env.COMSPEC ?? "cmd.exe") : "/bin/sh")

export function plannedRunner(options: {
  readonly plan: (input: { readonly command: string; readonly cwd: string }) => SpawnPlan
  readonly maxOutputBytes?: number
}): Runner {
  const maxBytes = options.maxOutputBytes ?? 65_536
  return {
    run: (input) =>
      Effect.promise(() => runOnce(input, options.plan({ command: input.command, cwd: input.cwd }), maxBytes)),
  }
}

export function shellRunner(options?: { shell?: string; maxOutputBytes?: number; env?: NodeJS.ProcessEnv }): Runner {
  const shell = options?.shell ?? defaultShell()
  const env = options?.env
  return plannedRunner({
    plan: () => ({ shell, ...(env ? { env: env as Record<string, string>, inherit: false } : {}) }),
    ...(options?.maxOutputBytes === undefined ? {} : { maxOutputBytes: options.maxOutputBytes }),
  })
}
