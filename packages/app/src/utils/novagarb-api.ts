import type { ServerConnection } from "@/context/server"
import { instanceFetch, instanceFetchResponse } from "@/utils/instance-fetch"

export interface NovaGarbCapability {
  readonly ready: boolean
  readonly reason?: string
}

export interface NovaGarbVoice {
  readonly id: string
  readonly name: string
  readonly engine: string
  readonly kind: string
  readonly language?: string
}

export interface NovaGarbVoiceStyle {
  readonly id: string
  readonly name: string
  readonly engine: string
  readonly kind?: string
  readonly note?: string
}

export interface NovaGarbStatus {
  readonly state: "off" | "connected" | "unavailable"
  readonly url?: string
  readonly version?: string
  readonly reason?: string
  readonly sameComputer?: boolean
  readonly capabilities: Readonly<Record<string, NovaGarbCapability>>
  readonly voices: readonly NovaGarbVoice[]
  readonly defaultVoice?: string
  readonly styles?: readonly NovaGarbVoiceStyle[]
}

export interface NovaGarbTranscript {
  readonly text: string
  readonly language?: string
  readonly seconds: number
}

export const NOVAGARB_KINDS = [
  "image",
  "edit",
  "video",
  "music",
  "sound",
  "speak",
  "transcribe",
  "describe",
  "train-image",
  "train-voice",
  "train-music",
  "classify",
] as const
export type NovaGarbKind = (typeof NOVAGARB_KINDS)[number]

export const novaGarbCan = (status: NovaGarbStatus | undefined, kind: NovaGarbKind) =>
  status?.state === "connected" && status.capabilities[kind]?.ready === true

export function novaGarbStatus(server: ServerConnection.HttpBase, signal?: AbortSignal) {
  return instanceFetch<NovaGarbStatus>(server, { route: "api/novagarb/status", timeoutMs: 20_000, ...(signal ? { signal } : {}) })
}

export function novaGarbCheck(server: ServerConnection.HttpBase) {
  return instanceFetch<NovaGarbStatus>(server, { method: "POST", route: "api/novagarb/check", timeoutMs: 30_000 })
}

export async function readSpeech(response: Response): Promise<Blob> {
  const bytes = await response.arrayBuffer()
  if (bytes.byteLength === 0) throw new Error("NovaGarb returned no sound for this text.")
  return new Blob([bytes], { type: "audio/wav" })
}

export function novaGarbSpeak(
  server: ServerConnection.HttpBase,
  request: {
    readonly text: string
    readonly voice?: string
    readonly style?: string
    readonly emotion?: string
  },
  signal?: AbortSignal,
) {
  return instanceFetchResponse(
    server,
    {
      method: "POST",
      route: "api/novagarb/speak",
      body: request,
      headers: { "content-type": "application/json" },
      timeoutMs: 300_000,
      ...(signal ? { signal } : {}),
    },
    readSpeech,
  )
}

export function novaGarbTranscribe(server: ServerConnection.HttpBase, recording: Blob, name: string, language?: string) {
  return instanceFetch<NovaGarbTranscript>(server, {
    method: "POST",
    route: "api/novagarb/transcribe",
    rawBody: recording,
    query: { name, ...(language ? { language } : {}) },
    headers: { "content-type": "application/octet-stream" },
    timeoutMs: 300_000,
  })
}
