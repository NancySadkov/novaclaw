export * as NovaGarbClient from "./client"

import fs from "fs"
import os from "os"
import path from "path"

export const PROTOCOL = "novagarb/1"
const BASE = "/novagarb/v1"

export const KINDS = [
  "image",
  "edit",
  "emotions",
  "video",
  "music",
  "cover",
  "sound",
  "speak",
  "transcribe",
  "describe",
  "train-image",
  "train-music",
  "train-voice",
  "classify",
] as const
export type Kind = (typeof KINDS)[number]

export interface Named {
  readonly id: string
  readonly name: string
  readonly note?: string
  readonly modes?: readonly ClassifyMode[]
  readonly defaultMode?: ClassifyMode
}

export type ClassifyMode = "one" | "each"

export interface ClassifyOptions {
  readonly model?: string
  readonly labels: readonly string[]
  readonly mode?: ClassifyMode
  readonly question?: string
  readonly signal?: AbortSignal
}

export interface Capability {
  readonly ready: boolean
  readonly reason?: string
  readonly models?: readonly Named[]
  readonly defaultModel?: string
  readonly loras?: readonly (Named & { readonly trigger?: string })[]
  readonly voices?: readonly (Named & { readonly engine: string; readonly kind: string; readonly language?: string })[]
  readonly defaultVoice?: string
  readonly styles?: readonly (Named & { readonly engine: string; readonly kind?: string })[]
  readonly emotions?: readonly Named[]
}

export interface Capabilities {
  readonly protocol: string
  readonly version: string
  readonly capabilities: Readonly<Record<Kind, Capability>>
}

export type JobStatus = "queued" | "running" | "paused" | "done" | "failed" | "canceled"

export interface ResultFile {
  readonly index: number
  readonly name: string
  readonly type: "image" | "video" | "audio" | "model" | "text" | "other"
  readonly mime: string
  readonly size: number
  readonly path: string
}

export interface Job {
  readonly id: number
  readonly kind: Kind
  readonly title: string
  readonly status: JobStatus
  readonly message?: string
  readonly progress?: { readonly done: number; readonly total: number }
  readonly error?: string
  readonly files: readonly ResultFile[]
  readonly text?: string
  readonly data?: Readonly<Record<string, unknown>>
}

export const ended = (status: JobStatus) => status === "done" || status === "failed" || status === "canceled"

export interface Advert {
  readonly protocol: string
  readonly url: string
  readonly token: string
  readonly pid: number
  readonly version: string
}

export interface Target {
  readonly url: string
  readonly token: string
}

export class NovaGarbError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message)
  }
}

export const advertPath = (home = os.homedir()) => path.join(home, ".local", "share", "novagarb", "service.json")

export function readAdvert(file = advertPath()): Advert | undefined {
  let raw: string
  try {
    raw = fs.readFileSync(file, "utf8")
  } catch {
    return undefined
  }
  try {
    const value = JSON.parse(raw) as Partial<Advert>
    if (value.protocol !== PROTOCOL || typeof value.url !== "string" || typeof value.token !== "string") return undefined
    return {
      protocol: value.protocol,
      url: value.url,
      token: value.token,
      pid: Number(value.pid ?? 0),
      version: String(value.version ?? ""),
    }
  } catch {
    return undefined
  }
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>

export interface SpeechRequest {
  readonly text: string
  readonly voice?: string
  readonly engine?: string
  readonly language?: string
  readonly speed?: number
  readonly style?: string
  readonly emotion?: string
}

export interface Transcript {
  readonly text: string
  readonly language?: string
  readonly seconds: number
  readonly segments: readonly { readonly start: number; readonly end: number; readonly text: string }[]
}

export interface LabelScore {
  readonly label: string
  readonly score: number
}

export interface Classified {
  readonly model: string
  readonly mode?: ClassifyMode
  readonly scores: readonly LabelScore[]
}

export interface ClassifiedMany {
  readonly model: string
  readonly mode?: ClassifyMode
  readonly results: readonly (readonly LabelScore[])[]
}

export const MAX_CLASSIFY_TEXTS = 64

export interface Client {
  readonly target: Target
  readonly info: (timeoutMs?: number) => Promise<{ readonly name: string; readonly protocol: string; readonly version: string }>
  readonly capabilities: (timeoutMs?: number) => Promise<Capabilities>
  readonly submit: (
    jobs: readonly { readonly kind: Kind; readonly request: Record<string, unknown>; readonly title?: string }[],
    client: string,
  ) => Promise<readonly Job[]>
  readonly job: (id: number, options?: { readonly waitSeconds?: number; readonly seen?: string; readonly signal?: AbortSignal }) => Promise<{ readonly job: Job; readonly seen: string }>
  readonly cancel: (id: number) => Promise<void>
  readonly file: (id: number, index: number) => Promise<Uint8Array>
  readonly upload: (name: string, bytes: Uint8Array) => Promise<string>
  readonly speak: (request: SpeechRequest, signal?: AbortSignal) => Promise<{ readonly audio: Uint8Array; readonly mime: string }>
  readonly transcribe: (bytes: Uint8Array, name: string, language?: string) => Promise<Transcript>
  readonly classify: (text: string, options: ClassifyOptions) => Promise<Classified>
  readonly classifyMany: (texts: readonly string[], options: ClassifyOptions) => Promise<ClassifiedMany>
}

const classifyBody = (options: ClassifyOptions) => ({
  ...(options.model ? { model: options.model } : {}),
  labels: options.labels,
  ...(options.mode ? { mode: options.mode } : {}),
  ...(options.question ? { question: options.question } : {}),
})

const unreachable = (url: string) => new NovaGarbError(`NovaGarb does not answer at ${url}.`)

export function make(target: Target, fetchImpl: FetchLike = (url, init) => fetch(url, init)): Client {
  const base = target.url.replace(/\/+$/, "") + BASE
  const call = async (
    route: string,
    init: RequestInit & { readonly timeoutMs?: number; readonly anonymous?: boolean } = {},
  ): Promise<Response> => {
    const timeout = AbortSignal.timeout(init.timeoutMs ?? 30_000)
    const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout
    let response: Response
    try {
      response = await fetchImpl(base + route, {
        ...init,
        signal,
        headers: { ...(init.headers ?? {}), ...(init.anonymous || !target.token ? {} : { Authorization: `Bearer ${target.token}` }) },
      })
    } catch {
      if (init.signal?.aborted) throw new NovaGarbError("The request to NovaGarb was stopped.")
      if (timeout.aborted) throw new NovaGarbError(`NovaGarb did not answer ${route.split("?")[0]} in time.`)
      throw unreachable(target.url)
    }
    if (response.ok) return response
    const body = await response.text().catch(() => "")
    let message = body.slice(0, 600)
    try {
      message = (JSON.parse(body) as { error?: string }).error ?? message
    } catch {}
    if (response.status === 401)
      message = target.token
        ? "NovaGarb refused the password. Check it in Settings → NovaGarb; it is the one set in NovaGarb's Config → Service for agents."
        : "NovaGarb has a password. Put it in Settings → NovaGarb; it is the one set in NovaGarb's Config → Service for agents."
    throw new NovaGarbError(message || `NovaGarb answered HTTP ${response.status}`, response.status)
  }
  const json = async <T>(route: string, init?: Parameters<typeof call>[1]): Promise<T> => (await call(route, init)).json() as Promise<T>
  const post = (body: unknown): RequestInit => ({
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
  const raw = (bytes: Uint8Array): RequestInit => ({
    method: "POST",
    headers: { "Content-Type": "application/octet-stream" },
    body: new Blob([bytes as Uint8Array<ArrayBuffer>]),
  })

  return {
    target,
    info: (timeoutMs = 3_000) => json("/info", { timeoutMs, anonymous: true }),
    capabilities: (timeoutMs = 30_000) => json("/capabilities", { timeoutMs }),
    submit: async (jobs, client) => (await json<{ jobs: Job[] }>("/jobs", { ...post({ jobs, client }), timeoutMs: 60_000 })).jobs,
    job: (id, options = {}) => {
      const query = new URLSearchParams()
      if (options.waitSeconds) query.set("wait", String(options.waitSeconds))
      if (options.seen) query.set("seen", options.seen)
      return json(`/jobs/${id}?${query}`, { timeoutMs: ((options.waitSeconds ?? 0) + 30) * 1000, signal: options.signal })
    },
    cancel: async (id) => {
      await call(`/jobs/${id}/cancel`, { method: "POST" })
    },
    file: async (id, index) => new Uint8Array(await (await call(`/jobs/${id}/files/${index}`, { timeoutMs: 600_000 })).arrayBuffer()),
    upload: async (name, bytes) =>
      (await json<{ path: string }>(`/uploads?name=${encodeURIComponent(name)}`, { ...raw(bytes), timeoutMs: 600_000 })).path,
    speak: async (request, signal) => {
      const response = await call("/speak", { ...post(request), timeoutMs: 300_000, signal })
      return { audio: new Uint8Array(await response.arrayBuffer()), mime: response.headers.get("content-type") ?? "audio/wav" }
    },
    transcribe: (bytes, name, language) => {
      const query = new URLSearchParams({ name, ...(language ? { language } : {}) })
      return json(`/transcribe?${query}`, { ...raw(bytes), timeoutMs: 600_000 })
    },
    classify: (text, options) =>
      json("/classify", {
        ...post({ text, ...classifyBody(options) }),
        timeoutMs: 300_000,
        ...(options.signal ? { signal: options.signal } : {}),
      }),
    classifyMany: (texts, options) =>
      json("/classify", {
        ...post({ texts, ...classifyBody(options) }),
        timeoutMs: 600_000,
        ...(options.signal ? { signal: options.signal } : {}),
      }),
  }
}
