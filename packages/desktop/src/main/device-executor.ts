import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises"
import { homedir, hostname, userInfo } from "node:os"
import { dirname, isAbsolute, join, resolve } from "node:path"
import { killTree } from "@novaclaw/core/util/kill-tree"
import { DesktopProtocol } from "@novaclaw/core/desktop/protocol"
import { DesktopLocalHost } from "@novaclaw/core/desktop/local-host"
import type { DeviceAnswer, DeviceCall, DeviceIdentity } from "../preload/types"

export const MAX_OUTPUT_BYTES = 1024 * 1024
export const MAX_FILE_BYTES = 20 * 1024 * 1024
const MAX_LISTED = 500

export const identity = (enabled: boolean, localServer: boolean): DeviceIdentity => {
  let user = "user"
  try {
    user = userInfo().username
  } catch {}
  const key = "desktop:" + createHash("sha256").update(`${hostname()}\n${user}\n${process.platform}`).digest("hex").slice(0, 32)
  return {
    key,
    label: hostname(),
    platform: "desktop",
    capabilities: enabled ? ["shell", "files", ...(process.platform === "win32" ? (["desktop"] as const) : [])] : [],
    enabled,
    localServer,
  }
}

const onDevice = (path: unknown): string => {
  const text = typeof path === "string" && path.trim() !== "" ? path.trim() : "."
  const expanded = text === "~" ? homedir() : text.startsWith("~/") || text.startsWith("~\\") ? join(homedir(), text.slice(2)) : text
  return isAbsolute(expanded) ? expanded : resolve(homedir(), expanded)
}

const shellFor = (command: string): { file: string; args: string[] } =>
  process.platform === "win32"
    ? { file: "powershell.exe", args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", command] }
    : { file: process.env.SHELL || "/bin/sh", args: ["-lc", command] }

export const run = (call: DeviceCall, signal: AbortSignal): Promise<DeviceAnswer> =>
  new Promise((done) => {
    const command = String(call.args.command ?? "")
    if (command.trim() === "") return done({ ok: false, error: "run needs a command." })
    const shell = shellFor(command)
    const child = spawn(shell.file, shell.args, {
      cwd: onDevice(call.args.cwd ?? "~"),
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    })
    const chunks: Buffer[] = []
    let size = 0
    let cut = false
    const take = (chunk: Buffer) => {
      if (size >= MAX_OUTPUT_BYTES) return void (cut = true)
      const room = MAX_OUTPUT_BYTES - size
      chunks.push(chunk.byteLength > room ? chunk.subarray(0, room) : chunk)
      size += Math.min(chunk.byteLength, room)
      if (chunk.byteLength > room) cut = true
    }
    child.stdout.on("data", take)
    child.stderr.on("data", take)
    const stop = (why: string) => {
      void killTree(child, { exited: () => child.exitCode !== null || child.signalCode !== null }).catch(() => undefined)
      finish({ ok: false, error: why, output: Buffer.concat(chunks).toString("utf8") })
    }
    const timer = setTimeout(() => stop(`The command ran past ${Math.round(call.timeoutMs / 1000)} s and was stopped.`), call.timeoutMs)
    const abort = () => stop("The server cancelled the command.")
    signal.addEventListener("abort", abort, { once: true })
    let finished = false
    function finish(answer: DeviceAnswer) {
      if (finished) return
      finished = true
      clearTimeout(timer)
      signal.removeEventListener("abort", abort)
      done(answer)
    }
    child.on("error", (error) => finish({ ok: false, error: `Could not start ${shell.file}: ${error.message}` }))
    child.on("close", (code) =>
      finish({
        ok: true,
        exitCode: code ?? -1,
        output: Buffer.concat(chunks).toString("utf8") + (cut ? `\n… (output cut at ${MAX_OUTPUT_BYTES} bytes)` : ""),
      }),
    )
  })

export const files = async (call: DeviceCall): Promise<DeviceAnswer> => {
  const target = onDevice(call.args.path)
  if (call.action === "ls") {
    const entries = await readdir(target, { withFileTypes: true })
    const lines = await Promise.all(
      entries.slice(0, MAX_LISTED).map(async (entry) => {
        if (entry.isDirectory()) return `${entry.name}/`
        const size = await stat(join(target, entry.name)).then((info) => info.size, () => undefined)
        return size === undefined ? entry.name : `${entry.name}  ${size} bytes`
      }),
    )
    const more = entries.length > MAX_LISTED ? `\n… and ${entries.length - MAX_LISTED} more` : ""
    return { ok: true, output: `${target}\n${lines.join("\n")}${more}` }
  }
  if (call.action === "read") {
    const info = await stat(target)
    if (info.isDirectory()) return { ok: false, error: `${target} is a folder; use ls.` }
    if (call.args.binary === true) {
      if (info.size > MAX_FILE_BYTES) return { ok: false, error: `${target} is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB.` }
      const bytes = await readFile(target)
      return { ok: true, output: "", name: target, data: bytes.toString("base64") }
    }
    if (info.size > MAX_OUTPUT_BYTES)
      return { ok: false, error: `${target} is ${info.size} bytes; read it with save_to to copy it to the server instead.` }
    return { ok: true, output: await readFile(target, "utf8") }
  }
  if (call.action === "write") {
    const bytes =
      typeof call.args.data === "string"
        ? Buffer.from(call.args.data, "base64")
        : typeof call.args.content === "string"
          ? Buffer.from(call.args.content, "utf8")
          : undefined
    if (bytes === undefined) return { ok: false, error: "write needs content." }
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, bytes)
    return { ok: true, output: `Wrote ${bytes.byteLength} bytes to ${target}` }
  }
  return { ok: false, error: `Unknown files action ${call.action}.` }
}

export const desktop = async (call: DeviceCall): Promise<DeviceAnswer> => {
  const request = DesktopProtocol.parseRequest(call.args.request)
  if (request === undefined) return { ok: false, error: "That is not a desktop request this client understands." }
  const host = DesktopLocalHost.get(undefined)
  if (host === undefined) return { ok: false, error: "This client has no screen it can drive." }
  return { ok: true, output: JSON.stringify(await host.perform(request)) }
}

export const execute = async (call: DeviceCall, signal: AbortSignal, enabled: boolean): Promise<DeviceAnswer> => {
  if (!enabled) return { ok: false, error: "This client was started with --no-device-bridge." }
  try {
    if (call.capability === "shell" && call.action === "run") return await run(call, signal)
    if (call.capability === "files") return await files(call)
    if (call.capability === "desktop") return await desktop(call)
    return { ok: false, error: `A desktop client does not do ${call.capability}/${call.action}.` }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}
