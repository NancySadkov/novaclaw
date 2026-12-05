export * as WindowsHost from "./windows-host"

import { Directory } from "../util/directory"
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import { readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { createInterface } from "node:readline"
import { killTree } from "../util/kill-tree"
import type { DesktopProtocol } from "./protocol"
import { DesktopProtocol as Protocol } from "./protocol"

export const START_TIMEOUT_MS = 30_000
export const REQUEST_TIMEOUT_MS = 60_000
export const IDLE_EXIT_MS = 10 * 60_000

interface Raw {
  readonly handle: string
  readonly processID: number
  readonly executable: string
  readonly commandLine?: string
  readonly cwd?: string
  readonly title: string
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly minimized: boolean
  readonly covered: boolean
  readonly foreground: boolean
}

export const windowOf = (raw: Raw): DesktopProtocol.WindowInfo => ({
  handle: String(raw.handle),
  pid: raw.processID,
  executable: raw.executable,
  commandLine: raw.commandLine ?? "",
  cwd: raw.cwd ?? "",
  title: raw.title,
  x: raw.x,
  y: raw.y,
  width: raw.width,
  height: raw.height,
  minimized: raw.minimized,
  covered: raw.covered,
  foreground: raw.foreground,
})

interface Pending {
  readonly id: string
  readonly resolve: (output: string) => void
  readonly reject: (error: Error) => void
}

class Helper {
  private child: ChildProcessWithoutNullStreams | undefined
  private ready: Promise<void> | undefined
  private waiting: Pending | undefined
  private stderr = ""
  private queue: Promise<unknown> = Promise.resolve()
  private idle: ReturnType<typeof setTimeout> | undefined

  constructor(private readonly source: string) {}

  private async script(): Promise<string> {
    const digest = createHash("sha256").update(this.source).digest("hex").slice(0, 16)
    const folder = path.join(tmpdir(), "novaclaw-desktop")
    const file = path.join(folder, `windows-helper-${digest}.ps1`)
    const current = await readFile(file, "utf8").catch(() => undefined)
    if (current !== this.source) {
      await Directory.ensure(folder)
      await writeFile(file, this.source, { encoding: "utf8", mode: 0o600 })
    }
    return file
  }

  private start(): Promise<void> {
    if (this.ready) return this.ready
    this.ready = (async () => {
      const file = await this.script()
      const child = spawn(
        "powershell.exe",
        ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", file],
        { stdio: ["pipe", "pipe", "pipe"], windowsHide: true },
      )
      this.child = child
      this.stderr = ""
      child.stderr.setEncoding("utf8")
      child.stderr.on("data", (chunk: string) => {
        this.stderr = (this.stderr + chunk).slice(-4000)
      })
      let started: (() => void) | undefined
      let refused: ((error: Error) => void) | undefined
      const ready = new Promise<void>((resolve, reject) => {
        started = resolve
        refused = reject
      })
      createInterface({ input: child.stdout }).on("line", (line) => {
        if (started) {
          if (line.includes('"ready"')) {
            started()
            started = undefined
          }
          return
        }
        const waiting = this.waiting
        if (!waiting) return
        this.waiting = undefined
        try {
          const reply = JSON.parse(line) as { id?: unknown; ok?: unknown; output?: unknown; error?: unknown }
          if (reply.id !== waiting.id) waiting.reject(new Error("the desktop helper answered out of turn"))
          else if (reply.ok === true) waiting.resolve(typeof reply.output === "string" ? reply.output : "")
          else waiting.reject(new Error(typeof reply.error === "string" && reply.error !== "" ? reply.error : "the desktop helper failed without a reason"))
        } catch {
          waiting.reject(new Error(`the desktop helper wrote an unreadable line: ${line.slice(0, 200)}`))
        }
      })
      child.on("exit", (code) => {
        const why = this.stderr.trim() || `the desktop helper exited with code ${code}`
        if (this.child === child) {
          this.child = undefined
          this.ready = undefined
        }
        refused?.(new Error(why))
        const waiting = this.waiting
        this.waiting = undefined
        waiting?.reject(new Error(why))
      })
      child.on("error", (error) => refused?.(new Error(`cannot start powershell.exe: ${error.message}`)))
      const timer = setTimeout(() => refused?.(new Error("the desktop helper did not start within 30 seconds")), START_TIMEOUT_MS)
      try {
        await ready
      } catch (error) {
        await this.stop()
        throw error
      } finally {
        clearTimeout(timer)
      }
    })()
    this.ready.catch(() => {
      this.ready = undefined
    })
    return this.ready
  }

  async stop(): Promise<void> {
    const child = this.child
    this.child = undefined
    this.ready = undefined
    if (!child) return
    child.stdin.end()
    await killTree(child, { exited: () => child.exitCode !== null || child.signalCode !== null }).catch(() => undefined)
  }

  private once(request: Readonly<Record<string, unknown>>, timeoutMs: number): Promise<string> {
    return (async () => {
      await this.start()
      const child = this.child
      if (!child) throw new Error("the desktop helper is not running")
      const id = randomUUID()
      return new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => {
          this.waiting = undefined
          void this.stop()
          reject(new Error(`the desktop helper did not answer ${String(request["op"])} within ${Math.round(timeoutMs / 1000)} seconds and was restarted`))
        }, timeoutMs)
        this.waiting = {
          id,
          resolve: (output) => {
            clearTimeout(timer)
            resolve(output)
          },
          reject: (error) => {
            clearTimeout(timer)
            reject(error)
          },
        }
        child.stdin.write(JSON.stringify({ ...request, id }) + "\n")
      })
    })()
  }

  call(request: Readonly<Record<string, unknown>>, timeoutMs = REQUEST_TIMEOUT_MS): Promise<string> {
    const turn = this.queue.then(() => this.once(request, timeoutMs))
    this.queue = turn.catch(() => undefined).finally(() => this.armIdle())
    return turn
  }

  private armIdle() {
    if (this.idle) clearTimeout(this.idle)
    this.idle = setTimeout(() => void this.stop(), IDLE_EXIT_MS)
    this.idle.unref?.()
  }
}

const json = (text: string): unknown => {
  try {
    return JSON.parse(text)
  } catch {
    throw new Error(`the desktop helper returned unreadable JSON: ${text.slice(0, 200)}`)
  }
}

export const make = (source: string): DesktopProtocol.Host & { readonly stop: () => Promise<void> } => {
  const helper = new Helper(source)
  const perform = async <K extends DesktopProtocol.Op>(request: DesktopProtocol.RequestOf<K>): Promise<DesktopProtocol.ReplyOf<K>> => {
    switch (request.op) {
      case "screen":
        return Protocol.checkReply(request.op, json(await helper.call(request)))
      case "windows":
        return Protocol.checkReply(request.op, (json(await helper.call(request)) as Raw[]).map(windowOf))
      case "inspect":
        return Protocol.checkReply(request.op, windowOf(json(await helper.call(request)) as Raw))
      case "at":
        return Protocol.checkReply(request.op, json(await helper.call(request)))
      case "capture": {
        const file = path.join(tmpdir(), "novaclaw-desktop", `capture-${randomUUID()}.png`)
        try {
          const shot = json(await helper.call({ ...request, path: file })) as {
            width: number
            height: number
            flashed: boolean
            flashMs: number
          }
          const png = (await readFile(file)).toString("base64")
          return Protocol.checkReply(request.op, {
            width: shot.width,
            height: shot.height,
            flashed: shot.flashed,
            flashMs: shot.flashed ? shot.flashMs : 0,
            png,
          })
        } finally {
          await rm(file, { force: true })
        }
      }
      default:
        return Protocol.checkReply(request.op, await helper.call(request))
    }
  }
  return { platform: "windows", perform: perform as DesktopProtocol.Host["perform"], stop: () => helper.stop() }
}
