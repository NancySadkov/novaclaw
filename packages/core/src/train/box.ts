import { Directory } from "../util/directory"
import { spawn, spawnSync } from "node:child_process"
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { Effect } from "effect"
import { Template } from "../template"
import type { Exec } from "./run"
import { type BoxStep, type Parsed, type Pipeline, fromManifest, manifestOf, minutesFor } from "./pipeline"
import { template, valuesOf } from "./templates"

export const OUTPUT_LINES = 200
export const MANIFEST_FILE = "pipeline.json"
const HOST = /^[A-Za-z0-9._-]{1,64}(@[A-Za-z0-9._:-]{1,253})?$/
const USER = /^[A-Za-z0-9._-]{1,64}$/
const ADDRESS = /^[A-Za-z0-9._:-]{1,253}$/
export const KEY_COMMENT = "novaclaw-pipelines"
const TRUST_TIMEOUT_MS = 60_000

export const keyPathOf = (root: string): string => path.join(root, "ssh", "novaclaw_ed25519")

export type Keyed = { readonly ok: true; readonly key: string; readonly publicKey: string } | { readonly ok: false; readonly error: string }

const privateKeys = new Set<string>()

export const ownerOnlyArgs = (key: string, user: string): readonly string[] => [key, "/inheritance:r", "/grant:r", `${user}:F`]

const keepPrivate = (key: string): string | undefined => {
  if (privateKeys.has(key)) return undefined
  if (process.platform === "win32") {
    const locked = spawnSync("icacls", ownerOnlyArgs(key, os.userInfo().username), { encoding: "utf8", windowsHide: true })
    if (locked.status !== 0) return `Windows refused to make NovaClaw's SSH key private: ${(locked.stderr || locked.stdout || "").trim()}`
  }
  privateKeys.add(key)
  return undefined
}

export const ensureKey = (root: string): Keyed => {
  const key = keyPathOf(root)
  if (!existsSync(key)) {
    Directory.ensureSync(path.dirname(key))
    const made = spawnSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", KEY_COMMENT, "-f", key], { encoding: "utf8", windowsHide: true })
    if (made.status !== 0 || !existsSync(key))
      return { ok: false, error: `NovaClaw could not make its SSH key with ssh-keygen: ${(made.stderr || made.error?.message || "").trim() || "no answer"}` }
  }
  const refused = keepPrivate(key)
  if (refused !== undefined) return { ok: false, error: refused }
  try {
    return { ok: true, key, publicKey: readFileSync(`${key}.pub`, "utf8").trim() }
  } catch {
    return { ok: false, error: `NovaClaw's SSH key at ${key} has no public half` }
  }
}

export const DEFAULT_KEYS = ["id_ed25519", "id_ecdsa", "id_rsa"] as const

export const identitiesOf = (root: string, home: string = os.homedir()): readonly string[] => {
  const keyed = ensureKey(root)
  const own = DEFAULT_KEYS.map((name) => path.join(home, ".ssh", name)).filter((file) => existsSync(file))
  return [...(keyed.ok ? [keyed.key] : []), ...own]
}

export const sshCommand = (root: string, home: string = os.homedir()): string =>
  ["ssh", ...identitiesOf(root, home).map((key) => `-i "${forward(key)}"`), "-o BatchMode=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=15 -o ServerAliveInterval=30 -o ServerAliveCountMax=4"].join(" ")

export const hostOf = (user: string | undefined, address: string): string | undefined => {
  const at = address.trim()
  const named = user?.trim() ?? ""
  if (at.includes("@")) return named === "" && validHost(at) ? at : undefined
  if (!ADDRESS.test(at)) return undefined
  if (named === "") return at
  return USER.test(named) ? `${named}@${at}` : undefined
}

const askpassOf = (folder: string): string => {
  if (process.platform === "win32") {
    const file = path.join(folder, "askpass.cmd")
    writeFileSync(file, '@powershell -NoProfile -NonInteractive -Command "[Console]::Out.WriteLine($env:NOVACLAW_SSH_PASSWORD)"\r\n')
    return file
  }
  const file = path.join(folder, "askpass.sh")
  writeFileSync(file, '#!/bin/sh\nprintf \'%s\\n\' "$NOVACLAW_SSH_PASSWORD"\n', { mode: 0o700 })
  return file
}

export const trust = (host: string, password: string, root: string): Effect.Effect<Done> =>
  Effect.gen(function* () {
    if (!validHost(host)) return { ok: false, lines: ["a host is name or user@name, like nancy@spark-0693.local"] }
    const keyed = ensureKey(root)
    if (!keyed.ok) return { ok: false, lines: [keyed.error] }
    if (!/^ssh-ed25519 [A-Za-z0-9+/=]+ [\w.-]+$/.test(keyed.publicKey)) return { ok: false, lines: ["NovaClaw's public key is not in the expected form"] }
    const scratch = path.join(root, "ssh", `askpass-${process.pid}-${Date.now()}`)
    Directory.ensureSync(scratch)
    try {
      const askpass = askpassOf(scratch)
      const remote =
        "umask 077; mkdir -p ~/.ssh && touch ~/.ssh/authorized_keys && " +
        `(grep -qxF '${keyed.publicKey}' ~/.ssh/authorized_keys || echo '${keyed.publicKey}' >> ~/.ssh/authorized_keys)`
      const lines: string[] = []
      const exitCode = yield* Effect.promise(
        () =>
          new Promise<number | null>((resolve) => {
            const child = spawn(
              "ssh",
              [
                "-o",
                "StrictHostKeyChecking=accept-new",
                "-o",
                "ConnectTimeout=15",
                "-o",
                "PubkeyAuthentication=no",
                "-o",
                "PreferredAuthentications=password,keyboard-interactive",
                "-o",
                "NumberOfPasswordPrompts=1",
                host,
                remote,
              ],
              {
                env: { ...process.env, SSH_ASKPASS: askpass, SSH_ASKPASS_REQUIRE: "force", DISPLAY: process.env["DISPLAY"] ?? "novaclaw:0", NOVACLAW_SSH_PASSWORD: password },
                stdio: ["ignore", "pipe", "pipe"],
                windowsHide: true,
              },
            )
            const timer = setTimeout(() => child.kill(), TRUST_TIMEOUT_MS)
            const collect = (chunk: Buffer) => {
              for (const line of chunk.toString("utf8").split(/\r?\n/)) if (line.trim() !== "") lines.push(line.split(password).join("***"))
            }
            child.stdout.on("data", collect)
            child.stderr.on("data", collect)
            child.on("error", (error) => {
              lines.push(`could not start ssh: ${error.message}`)
              clearTimeout(timer)
              resolve(127)
            })
            child.on("close", (code) => {
              clearTimeout(timer)
              resolve(code)
            })
          }),
      )
      return exitCode === 0 ? { ok: true, lines: [`${host} now lets NovaClaw in with its own key`] } : { ok: false, lines }
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
  })

export interface Done {
  readonly ok: boolean
  readonly lines: readonly string[]
}

export const folderOf = (root: string, model: string): string => path.join(root, "pipelines", model.replace(/[^A-Za-z0-9._-]+/g, "_"))

export const writeBox = (folder: string, pipeline: Pipeline, entry: unknown): string => {
  const box = path.join(folder, "box")
  Directory.ensureSync(box)
  for (const [name, text] of Object.entries(template(pipeline.template)?.files ?? {})) {
    const file = path.join(box, name)
    Directory.ensureSync(path.dirname(file))
    writeFileSync(file, text.replace(/\r\n/g, "\n"))
  }
  writeFileSync(path.join(box, MANIFEST_FILE), JSON.stringify(manifestOf(pipeline, entry), null, 2))
  return box
}

const forward = (file: string): string => file.replace(/\\/g, "/")

export const render = (
  input: {
    readonly pipeline: Pipeline
    readonly step: BoxStep
    readonly root: string
    readonly entry: unknown
    readonly operatorName: string
    readonly values?: Readonly<Record<string, string>>
  },
): Effect.Effect<{ readonly command: string; readonly folder: string } | { readonly failure: string }> =>
  Effect.gen(function* () {
    const command = input.pipeline.steps[input.step]
    if (command === undefined) return { failure: `this pipeline has no ${input.step} step` }
    const folder = folderOf(input.root, input.pipeline.model)
    const box = writeBox(folder, input.pipeline, input.entry)
    const values = {
      ...valuesOf(input.pipeline),
      MODEL: input.pipeline.model,
      BOX_DIR: forward(box),
      MANIFEST: forward(path.join(box, MANIFEST_FILE)),
      SSH: sshCommand(input.root),
      ...input.values,
    }
    const rendered = yield* Effect.promise(() =>
      Template.render(command, { context: { operatorName: input.operatorName, agentName: "", now: Date.now() }, values, refuseUnknownNames: true }),
    )
    if (rendered.failure !== undefined) return { failure: `the ${input.step} step did not render: ${rendered.failure.message}` }
    return { command: rendered.text, folder }
  })

export const run = (
  input: {
    readonly pipeline: Pipeline
    readonly step: BoxStep
    readonly root: string
    readonly entry: unknown
    readonly operatorName: string
    readonly exec: (input: Exec) => Promise<{ readonly exitCode: number | null; readonly timedOut: boolean }>
    readonly values?: Readonly<Record<string, string>>
  },
): Effect.Effect<Done> =>
  Effect.gen(function* () {
    const command = input.pipeline.steps[input.step]
    if (command === undefined) return { ok: false, lines: [`this pipeline has no ${input.step} step`] }
    const folder = folderOf(input.root, input.pipeline.model)
    const box = writeBox(folder, input.pipeline, input.entry)
    const values = {
      ...valuesOf(input.pipeline),
      MODEL: input.pipeline.model,
      BOX_DIR: forward(box),
      MANIFEST: forward(path.join(box, MANIFEST_FILE)),
      SSH: sshCommand(input.root),
      ...input.values,
    }
    const rendered = yield* Effect.promise(() =>
      Template.render(command, { context: { operatorName: input.operatorName, agentName: "", now: Date.now() }, values, refuseUnknownNames: true }),
    )
    if (rendered.failure !== undefined) return { ok: false, lines: [`the ${input.step} step did not render: ${rendered.failure.message}`] }
    const lines: string[] = []
    const result = yield* Effect.promise(() =>
      input.exec({
        command: rendered.text,
        cwd: folder,
        timeoutMs: minutesFor(input.pipeline, input.step) * 60_000,
        signal: new AbortController().signal,
        onLine: (line) => {
          lines.push(line)
          if (lines.length > OUTPUT_LINES) lines.shift()
        },
      }),
    )
    if (result.timedOut) lines.push(`the ${input.step} step took longer than ${minutesFor(input.pipeline, input.step)} minutes`)
    else if (result.exitCode !== 0) lines.push(`the ${input.step} step exited with ${result.exitCode}`)
    return { ok: result.exitCode === 0 && !result.timedOut, lines }
  })

export type Discovered = { readonly ok: true; readonly pipeline: Pipeline; readonly entry?: unknown } | { readonly ok: false; readonly error: string }

export const validHost = (host: string): boolean => HOST.test(host)

export const hostsIn = (config: string): readonly string[] => {
  const hosts = new Set<string>()
  for (const line of config.split(/\r?\n/)) {
    const match = /^\s*Host\s+(.+)$/i.exec(line)
    if (match === null) continue
    for (const name of match[1]!.trim().split(/\s+/)) if (!/[*?!]/.test(name) && validHost(name)) hosts.add(name)
  }
  return [...hosts]
}

export const sshHosts = (): readonly string[] => {
  try {
    return hostsIn(readFileSync(path.join(os.homedir(), ".ssh", "config"), "utf8"))
  } catch {
    return []
  }
}

export const discover = (
  host: string,
  root: string,
  exec: (input: Exec) => Promise<{ readonly exitCode: number | null; readonly timedOut: boolean }>,
): Effect.Effect<Discovered> =>
  Effect.gen(function* () {
    if (!validHost(host)) return { ok: false, error: "a host is name or user@name, like nancy@spark-0693.local" }
    Directory.ensureSync(root)
    const lines: string[] = []
    const result = yield* Effect.promise(() =>
      exec({
        command: `${sshCommand(root)} ${host} cat train/rig/${MANIFEST_FILE}`,
        cwd: root,
        timeoutMs: 60_000,
        signal: new AbortController().signal,
        onLine: (line) => void lines.push(line),
      }),
    )
    const text = lines.join("\n")
    if (result.exitCode !== 0 || result.timedOut) {
      const reason = lines.filter((line) => line.trim() !== "").slice(-3).join(" ") || "no answer"
      const hint = /Permission denied/.test(reason)
        ? host.includes("@")
          ? " Give the password once to let NovaClaw in."
          : ` Give the user name to log in as; ssh tried ${os.userInfo().username}.`
        : ""
      return { ok: false, error: `no pipeline found on ${host}: ${reason}${hint}` }
    }
    const start = text.indexOf("{")
    const raw = (() => {
      try {
        return JSON.parse(text.slice(start)) as unknown
      } catch {
        return undefined
      }
    })()
    if (raw === undefined) return { ok: false, error: `${host} has a ${MANIFEST_FILE} that is not JSON` }
    const parsed: Parsed = fromManifest(raw)
    if (!parsed.ok) return { ok: false, error: `${host}'s ${MANIFEST_FILE}: ${parsed.error}` }
    const entry = (raw as Record<string, unknown>)["entry"]
    const values = parsed.pipeline.values["HOST"] === host ? parsed.pipeline.values : { ...parsed.pipeline.values, HOST: host }
    return { ok: true, pipeline: { ...parsed.pipeline, values }, ...(entry === undefined ? {} : { entry }) }
  })
