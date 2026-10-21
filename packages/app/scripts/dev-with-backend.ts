import { spawn, type ChildProcess } from "node:child_process"
import path from "node:path"
import { existsSync } from "node:fs"
import { killTreeSync } from "@novaclaw/core/util/kill-tree"

const API_PORT = 4096
const REPO = path.resolve(import.meta.dir, "..", "..", "..")
const PROBE = `http://127.0.0.1:${API_PORT}/api/recipe`

const alreadyServing = async (): Promise<boolean> => {
  try {
    const res = await fetch(PROBE, { signal: AbortSignal.timeout(1500) })
    return res.ok
  } catch {
    return false
  }
}

const children: ChildProcess[] = []

const stop = (child: ChildProcess) =>
  killTreeSync(child, { exited: () => child.exitCode !== null || child.signalCode !== null })

function shutdown(code: number): never {
  for (const child of children) stop(child)
  process.exit(code)
}

const prefix = (label: string, stream: NodeJS.ReadableStream | null) => {
  stream?.on("data", (chunk: Buffer) => {
    for (const line of chunk.toString().split("\n")) if (line.trim()) process.stdout.write(`[${label}] ${line}\n`)
  })
}

if (await alreadyServing()) {
  process.stdout.write(`[backend] reusing the server already on :${API_PORT}\n`)
} else {
  process.stdout.write(`[backend] starting on :${API_PORT}…\n`)
  const imagemagick = path.join(REPO, "packages", "desktop", "resources", "third-party", "imagemagick")
  const magickBinary = path.join(imagemagick, process.platform === "win32" ? "magick.exe" : "magick")
  const backendEnv = existsSync(magickBinary) ? { ...process.env, NOVACLAW_IMAGEMAGICK_PATH: imagemagick } : process.env
  const backend = spawn(
    "bun",
    ["run", "--conditions=browser", "packages/novaclaw/src/index.ts", "serve", "--port", String(API_PORT)],
    { cwd: REPO, stdio: ["ignore", "pipe", "pipe"], shell: process.platform === "win32", env: backendEnv },
  )
  children.push(backend)
  prefix("backend", backend.stdout)
  prefix("backend", backend.stderr)
  backend.on("exit", (code) => {
    process.stdout.write(`[backend] exited (${code}) — the app cannot reach a server\n`)
  })
  for (let i = 0; i < 40 && !(await alreadyServing()); i += 1) await Bun.sleep(250)
}

const vite = spawn("bunx", ["vite"], {
  cwd: path.resolve(import.meta.dir, ".."),
  stdio: ["ignore", "inherit", "inherit"],
  shell: process.platform === "win32",
})
children.push(vite)
vite.on("exit", (code) => shutdown(code ?? 0))

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => shutdown(0))
process.on("exit", () => {
  for (const child of children) stop(child)
})
