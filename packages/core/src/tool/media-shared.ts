export * as MediaShared from "./media-shared"

import { Directory } from "../util/directory"
import fs from "fs/promises"
import path from "path"
import { ToolFailure } from "@novaclaw/llm"
import { Effect } from "effect"
import { Access } from "../access"
import { LocationMutation } from "../location-mutation"
import { SessionOrigin } from "../session/origin"
import { NovaGarbClient } from "../novagarb/client"
import { NovaGarb } from "../novagarb/service"
import type { Tool } from "./tool"

export interface Services {
  readonly novaGarb: NovaGarb.Interface
  readonly mutation: LocationMutation.Interface
  readonly access: Access.Interface
}

export interface Saved {
  readonly path: string
  readonly type: string
}

export const DEFAULT_FOLDER = "media"
const RESERVE_MS = 20_000
const DEFAULT_WAIT_MS = 10 * 60_000

export const fail = (message: string) => new ToolFailure({ message })

const failureOf = (error: unknown, fallback: string) => {
  if (error instanceof ToolFailure) return error
  const denial = Access.denialMessage(error)
  if (denial) return fail(denial)
  if (error instanceof NovaGarb.UnavailableError) return fail(`NovaGarb is not available: ${error.reason}`)
  if (error instanceof NovaGarbClient.NovaGarbError) return fail(error.message)
  if (error instanceof LocationMutation.PathError)
    return fail(`${error.path} is outside the folder you work in. Give a path inside it.`)
  return fail(fallback)
}

export const mapFailure =
  (fallback: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, ToolFailure, R> =>
    effect.pipe(Effect.mapError((error) => failureOf(error, fallback)))

const attempt = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: (error) => (error instanceof NovaGarbClient.NovaGarbError ? error : fail(String(error instanceof Error ? error.message : error))) })

export const connect = (services: Services) => services.novaGarb.connect()

export const clientName = (context: Tool.Context) => `NovaClaw: ${context.agent}`

export const inputFile = (services: Services, context: Tool.Context, file: string, what: string) =>
  Effect.gen(function* () {
    const target = yield* services.mutation.resolve({ path: file, kind: "file", readsContent: true })
    yield* services.access.check({
      sessionID: context.sessionID,
      agent: context.agent,
      need: "read",
      subjects: [target.canonical],
      attachments: [...(context.attachmentPaths ?? [])],
    })
    const found = yield* Effect.promise(() =>
      fs.stat(target.canonical).then(
        (stat) => stat.isFile(),
        () => false,
      ),
    )
    if (!found) return yield* Effect.fail(fail(`${what} was not found: ${file}`))
    return target.canonical
  })

export const forNovaGarb = (connection: NovaGarb.Connection, canonical: string) =>
  connection.status.sameComputer
    ? Effect.succeed(canonical)
    : attempt(async () => connection.client.upload(path.basename(canonical), new Uint8Array(await fs.readFile(canonical))))

export const deadlineAt = (context: Tool.Context) =>
  context.deadline === undefined ? Date.now() + DEFAULT_WAIT_MS : context.deadline.expiresAt - RESERVE_MS

export const submit = (
  connection: NovaGarb.Connection,
  context: Tool.Context,
  jobs: readonly { readonly kind: NovaGarbClient.Kind; readonly request: Record<string, unknown>; readonly title?: string }[],
) => attempt(() => connection.client.submit(jobs, clientName(context)))

export const waitFor = (connection: NovaGarb.Connection, ids: readonly number[], until: number) =>
  attempt(async () => {
    const final: NovaGarbClient.Job[] = []
    for (const id of ids) {
      let seen = ""
      for (;;) {
        const left = until - Date.now()
        if (left <= 1_000) {
          final.push((await connection.client.job(id)).job)
          break
        }
        const answer = await connection.client.job(id, { waitSeconds: Math.max(1, Math.min(25, Math.floor(left / 1000))), seen })
        seen = answer.seen
        if (NovaGarbClient.ended(answer.job.status)) {
          final.push(answer.job)
          break
        }
      }
    }
    return final
  })

const safeName = (name: string) => path.basename(name).replace(/[^\w.-]+/g, "_")

const deliverable = (job: NovaGarbClient.Job) => {
  const media = job.files.filter((file) => file.type === "image" || file.type === "video" || file.type === "audio")
  if (job.kind === "video") {
    const videos = media.filter((file) => file.type === "video")
    return videos.length > 0 ? videos : media.slice(0, 1)
  }
  if (job.kind === "music") return [...media, ...job.files.filter((file) => file.name.endsWith(".abc"))]
  if (job.kind === "transcribe" || job.kind === "describe" || job.kind.startsWith("train-")) return []
  return media
}

export const save = (
  services: Services,
  context: Tool.Context,
  connection: NovaGarb.Connection,
  job: NovaGarbClient.Job,
  folder: string,
) =>
  Effect.gen(function* () {
    const saved: Saved[] = []
    for (const file of deliverable(job)) {
      const relative = `${folder.replace(/[\\/]+$/, "")}/${job.kind}-${job.id}-${safeName(file.name)}`
      const target = yield* services.mutation.resolve({ path: relative, kind: "file", readsContent: false })
      yield* services.access.check({
        sessionID: context.sessionID,
        agent: context.agent,
        need: "write",
        subjects: [target.canonical],
      })
      yield* attempt(async () => {
        await Directory.ensure(path.dirname(target.canonical))
        if (connection.status.sameComputer) await fs.copyFile(file.path, target.canonical)
        else await fs.writeFile(target.canonical, await connection.client.file(job.id, file.index))
      })
      saved.push({ path: target.canonical.split(path.sep).join("/"), type: file.type })
    }
    return saved
  })

export const jobLines = (job: NovaGarbClient.Job, saved: readonly Saved[]): string[] => {
  const head = `${job.title} (job ${job.id})`
  if (job.status === "done") {
    const lines = [`${head}: done.`]
    for (const file of saved) lines.push(`  saved ${file.type}: ${file.path}`)
    if (job.text) lines.push(SessionOrigin.externalContentFrame("NovaGarb result") + job.text)
    return lines
  }
  if (job.status === "failed") return [`${head}: failed. ${job.error ?? "NovaGarb gave no reason."}`]
  if (job.status === "canceled") return [`${head}: was stopped.`]
  const progress = job.progress?.total ? ` ${job.progress.done}/${job.progress.total}` : ""
  return [
    `${head}: still ${job.status === "queued" ? "waiting in NovaGarb's queue" : "running"}${progress}${job.message ? ` (${job.message})` : ""}. ` +
      `Ask again later with jobs: [${job.id}] to collect it; do not start it a second time.`,
  ]
}

export const capabilityLines = (status: NovaGarb.Status, kinds: readonly NovaGarbClient.Kind[]): string[] => {
  const lines: string[] = []
  for (const kind of kinds) {
    const capability = status.capabilities?.[kind]
    if (!capability) continue
    if (!capability.ready) {
      lines.push(`${kind}: not available. ${capability.reason ?? ""}`.trim())
      continue
    }
    const parts: string[] = []
    if (capability.loras?.length)
      parts.push(`trained LoRAs ${capability.loras.map((lora) => (lora.note ? `${lora.id} (${lora.note})` : lora.id)).join(", ")}`)
    if (capability.voices?.length) {
      const shown = capability.voices.slice(0, 40).map((voice) => (voice.kind === "builtin" ? voice.id : `${voice.id} (${voice.kind})`))
      parts.push(`voices ${shown.join(", ")}${capability.voices.length > shown.length ? `, and ${capability.voices.length - shown.length} more` : ""}${capability.defaultVoice ? ` (default ${capability.defaultVoice})` : ""}`)
    }
    lines.push(`${kind}: available${parts.length ? `; ${parts.join("; ")}` : ""}.`)
  }
  return lines
}
