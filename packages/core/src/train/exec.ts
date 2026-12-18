import { spawn } from "node:child_process"
import { Readable } from "node:stream"
import { HostExec } from "../host-exec"
import { Shell } from "../shell"
import type { Exec } from "./run"

export const exec = (input: Exec): Promise<{ readonly exitCode: number | null; readonly timedOut: boolean }> =>
  new Promise((resolve) => {
    const file = Shell.agentDefault()
    const child = spawn(file, Shell.args(file, input.command, input.cwd), {
      cwd: input.cwd,
      env: HostExec.childEnv({ consent: "none" }).vars,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    })
    let timedOut = false
    let settled = false
    const stop = () => {
      if (child.pid !== undefined) Shell.killTreeSync(child.pid)
    }
    const expire = () => {
      timedOut = true
      stop()
    }
    let timer = setTimeout(expire, input.timeoutMs)
    const onLine = (line: string) => {
      if (input.stallMs !== undefined && input.showsProgress?.(line) === true) {
        clearTimeout(timer)
        timer = setTimeout(expire, input.stallMs)
      }
      input.onLine(line)
    }
    const onAbort = () => stop()
    input.signal.addEventListener("abort", onAbort)
    const lines = (stream: NodeJS.ReadableStream) => {
      let held = ""
      stream.on("data", (chunk: Buffer) => {
        held += chunk.toString("utf8")
        const parts = held.split(/\r?\n/)
        held = parts.pop() ?? ""
        for (const line of parts) onLine(line)
      })
      stream.on("end", () => {
        if (held !== "") onLine(held)
        held = ""
      })
    }
    lines(child.stdout!)
    lines(child.stderr!)
    const finish = (exitCode: number | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      input.signal.removeEventListener("abort", onAbort)
      resolve({ exitCode, timedOut })
    }
    child.on("error", (error) => {
      input.onLine(`could not start the step: ${error.message}`)
      finish(127)
    })
    child.on("close", (code) => finish(code))
  })

export const feed = (input: {
  readonly command: string
  readonly cwd: string
  readonly source: AsyncIterable<Uint8Array>
  readonly timeoutMs: number
  readonly onLine: (line: string) => void
}): Promise<{ readonly exitCode: number | null; readonly timedOut: boolean }> =>
  new Promise((resolve) => {
    const file = Shell.agentDefault()
    const child = spawn(file, Shell.args(file, input.command, input.cwd), {
      cwd: input.cwd,
      env: HostExec.childEnv({ consent: "none" }).vars,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    })
    let timedOut = false
    let settled = false
    const stop = () => {
      if (child.pid !== undefined && child.exitCode === null) Shell.killTreeSync(child.pid)
    }
    const timer = setTimeout(() => {
      timedOut = true
      stop()
    }, input.timeoutMs)
    const lines = (stream: NodeJS.ReadableStream) => {
      let held = ""
      stream.on("data", (chunk: Buffer) => {
        held += chunk.toString("utf8")
        const parts = held.split(/\r?\n/)
        held = parts.pop() ?? ""
        for (const line of parts) input.onLine(line)
      })
      stream.on("end", () => {
        if (held !== "") input.onLine(held)
        held = ""
      })
    }
    lines(child.stdout!)
    lines(child.stderr!)
    const finish = (exitCode: number | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ exitCode, timedOut })
    }
    child.on("error", (error) => {
      input.onLine(`could not start the step: ${error.message}`)
      finish(127)
    })
    child.on("close", (code) => finish(code))
    child.stdin!.on("error", () => undefined)
    void Readable.from(input.source)
      .on("error", (error: Error) => {
        input.onLine(`the archive stopped arriving: ${error.message}`)
        stop()
      })
      .pipe(child.stdin!)
  })

export interface Streamed {
  readonly stdout: ReadableStream<Uint8Array>
  readonly failure: Promise<string | undefined>
  readonly stop: () => void
}

export const stream = (input: { readonly command: string; readonly cwd: string }): Streamed => {
  const file = Shell.agentDefault()
  const child = spawn(file, Shell.args(file, input.command, input.cwd), {
    cwd: input.cwd,
    env: HostExec.childEnv({ consent: "none" }).vars,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  })
  let errors = ""
  child.stderr!.on("data", (chunk: Buffer) => {
    if (errors.length < 4000) errors += chunk.toString("utf8")
  })
  const failure = new Promise<string | undefined>((resolve) => {
    child.on("error", (error) => resolve(`could not start the step: ${error.message}`))
    child.on("close", (code) => resolve(code === 0 ? undefined : errors.trim() || `the step exited with ${code}`))
  })
  const stop = () => {
    if (child.pid !== undefined && child.exitCode === null) Shell.killTreeSync(child.pid)
  }
  return { stdout: Readable.toWeb(child.stdout!) as unknown as ReadableStream<Uint8Array>, failure, stop }
}
