import { Speakable } from "@novaclaw/core/novagarb/speakable"
import { NovaGarbClient } from "@novaclaw/core/novagarb/client"
import { NovaGarb } from "@novaclaw/core/novagarb/service"
import { Emotion } from "@novaclaw/core/emotion"
import { EmotionFaces } from "@novaclaw/core/agent/emotion-faces"
import { InvalidRequestError } from "@novaclaw/protocol/errors"
import {
  MAX_EMOTION_AVATAR_BYTES,
  MAX_EMOTION_SET_BYTES,
  MAX_SPOKEN_AUDIO_BYTES,
  NOVAGARB_UNAVAILABLE_KIND,
} from "@novaclaw/protocol/groups/novagarb"
import fs from "node:fs/promises"
import { Effect } from "effect"
import { HttpServerRequest, HttpServerResponse } from "effect/unstable/http"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import { NovaGarbApi, handlerLayer } from "../handler-api"

export const statusView = (status: NovaGarb.Status) => {
  const speak = status.capabilities?.speak
  return {
    state: status.state,
    ...(status.url === undefined ? {} : { url: status.url }),
    ...(status.version === undefined ? {} : { version: status.version }),
    ...(status.reason === undefined ? {} : { reason: status.reason }),
    ...(status.sameComputer === undefined ? {} : { sameComputer: status.sameComputer }),
    capabilities: Object.fromEntries(
      Object.entries(status.capabilities ?? {}).map(([kind, capability]) => [
        kind,
        { ready: capability.ready, ...(capability.reason === undefined ? {} : { reason: capability.reason }) },
      ]),
    ),
    voices: (speak?.voices ?? []).map((voice) => ({
      id: voice.id,
      name: voice.name,
      engine: voice.engine,
      kind: voice.kind,
      ...(voice.language ? { language: voice.language } : {}),
    })),
    ...(speak?.defaultVoice ? { defaultVoice: speak.defaultVoice } : {}),
    styles: (speak?.styles ?? []).map((style) => ({
      id: style.id,
      name: style.name,
      engine: style.engine,
      ...(style.kind ? { kind: style.kind } : {}),
      ...(style.note ? { note: style.note } : {}),
    })),
  }
}

const stylesFor = (status: NovaGarb.Status, voice: string | undefined) => {
  const speak = status.capabilities?.speak
  const spokenBy = voice?.trim() || speak?.defaultVoice || ""
  const engine = (speak?.voices ?? []).find((known) => known.id === spokenBy || known.name === spokenBy)?.engine
  return (speak?.styles ?? []).filter((candidate) => engine === undefined || candidate.engine === engine)
}

export const offeredStyle = (
  status: NovaGarb.Status,
  voice: string | undefined,
  wanted: string | undefined,
): string | undefined => {
  const style = wanted?.trim() ?? ""
  if (style === "") return undefined
  return stylesFor(status, voice).some((candidate) => candidate.id === style) ? style : undefined
}

export const feltState = (status: NovaGarb.Status, emotion: string | undefined): string | undefined => {
  const state = emotion ? Emotion.resolve(emotion) : undefined
  if (state === undefined || state.id === Emotion.NEUTRAL) return undefined
  const offered = status.capabilities?.emotions?.emotions
  return offered?.some((candidate) => candidate.id === state.id) ? state.id : undefined
}

const unavailable = (message: string) => new InvalidRequestError({ kind: NOVAGARB_UNAVAILABLE_KIND, message })

const connectFor = (novaGarb: NovaGarb.Interface, kind: NovaGarbClient.Kind, what: string) =>
  Effect.gen(function* () {
    const connection = yield* novaGarb.connect().pipe(Effect.mapError((error) => unavailable(error.reason)))
    const capability = connection.status.capabilities?.[kind]
    if (!capability?.ready) return yield* unavailable(capability?.reason ?? `NovaGarb cannot ${what} right now.`)
    return connection
  })

const call = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (error) => unavailable(error instanceof Error ? error.message : String(error)),
  })

export const NovaGarbHandler = handlerLayer(
  HttpApiBuilder.group(NovaGarbApi, "server.novagarb", (handlers) =>
    Effect.gen(function* () {
      const novaGarb = yield* NovaGarb.Service
      return handlers
        .handle("novagarb.status", () => novaGarb.status().pipe(Effect.map(statusView)))
        .handle("novagarb.check", () => novaGarb.status({ fresh: true }).pipe(Effect.map(statusView)))
        .handle("novagarb.speak", (ctx) =>
          Effect.gen(function* () {
            const text = Speakable.fromMarkdown(ctx.payload.text)
            if (text.length === 0) return yield* new InvalidRequestError({ message: "There is nothing to say in this text.", field: "text" })
            const connection = yield* connectFor(novaGarb, "speak", "speak")
            const felt = feltState(connection.status, ctx.payload.emotion)
            const style = felt === undefined ? offeredStyle(connection.status, ctx.payload.voice, ctx.payload.style) : undefined
            const spoken = yield* call(() =>
              connection.client.speak({
                text,
                ...(ctx.payload.voice ? { voice: ctx.payload.voice } : {}),
                ...(style ? { style } : {}),
                ...(felt ? { emotion: felt } : {}),
              }),
            )
            return spoken.audio
          }),
        )
        .handle("novagarb.emotions.status", (ctx) => Effect.promise(() => EmotionFaces.status(ctx.params.agentID)))
        .handleRaw("novagarb.emotions.start", (ctx) =>
          Effect.gen(function* () {
            const request = yield* HttpServerRequest.HttpServerRequest
            const avatar = new Uint8Array(
              yield* request.arrayBuffer.pipe(
                Effect.mapError(
                  (error) => new InvalidRequestError({ message: error instanceof Error ? error.message : String(error), field: "body" }),
                ),
              ),
            )
            if (avatar.byteLength > MAX_EMOTION_AVATAR_BYTES || EmotionFaces.pictureType(avatar) !== "png")
              return yield* new InvalidRequestError({ message: "The avatar must be sent as a PNG picture of at most 16 MB.", field: "body" })
            const connection = yield* connectFor(novaGarb, "emotions", "draw emotion pictures")
            const query = new URL(ctx.request.url, "http://localhost").searchParams
            const subject = query.get("subject") ?? undefined
            EmotionFaces.start({
              client: connection.client,
              agentID: ctx.params.agentID,
              name: query.get("name")?.trim() || ctx.params.agentID,
              avatar,
              ...(subject === undefined ? {} : { subject }),
            })
            return yield* HttpServerResponse.json(yield* Effect.promise(() => EmotionFaces.status(ctx.params.agentID))).pipe(Effect.orDie)
          }),
        )
        .handleRaw("novagarb.emotions.upload", (ctx) =>
          Effect.gen(function* () {
            const request = yield* HttpServerRequest.HttpServerRequest
            const zip = new Uint8Array(
              yield* request.arrayBuffer.pipe(
                Effect.mapError(
                  (error) => new InvalidRequestError({ message: error instanceof Error ? error.message : String(error), field: "body" }),
                ),
              ),
            )
            if (zip.byteLength === 0 || zip.byteLength > MAX_EMOTION_SET_BYTES)
              return yield* new InvalidRequestError({ message: "An emotion set must be a zip file of at most 512 MB.", field: "body" })
            yield* Effect.tryPromise({
              try: () => EmotionFaces.importBytes(ctx.params.agentID, zip),
              catch: (error) => new InvalidRequestError({ message: error instanceof Error ? error.message : String(error), field: "body" }),
            })
            return yield* HttpServerResponse.json(yield* Effect.promise(() => EmotionFaces.status(ctx.params.agentID))).pipe(Effect.orDie)
          }),
        )
        .handleRaw("novagarb.emotions.download", (ctx) =>
          Effect.gen(function* () {
            const bytes = yield* Effect.promise(() =>
              fs.readFile(EmotionFaces.setPath(ctx.params.agentID)).then(
                (file) => new Uint8Array(file),
                () => undefined,
              ),
            )
            if (bytes === undefined)
              return yield* new InvalidRequestError({ message: "This agent has no emotion set.", field: "agentID" })
            return HttpServerResponse.raw(bytes, { headers: { "content-type": "application/zip", "cache-control": "no-store" } })
          }),
        )
        .handleRaw("novagarb.emotions.face", (ctx) =>
          Effect.gen(function* () {
            const picture = yield* Effect.promise(() => EmotionFaces.read(ctx.params.agentID, ctx.params.state))
            if (picture === undefined)
              return yield* new InvalidRequestError({ message: "This agent has no picture for that emotion state.", field: "state" })
            const asked = new URL(ctx.request.url, "http://localhost").searchParams.get("v")
            return HttpServerResponse.raw(picture.bytes, {
              headers: { "content-type": picture.mime, "cache-control": EmotionFaces.cacheControl(asked, picture) },
            })
          }),
        )
        .handleRaw("novagarb.transcribe", (ctx) =>
          Effect.gen(function* () {
            const request = yield* HttpServerRequest.HttpServerRequest
            const bytes = new Uint8Array(
              yield* request.arrayBuffer.pipe(
                Effect.mapError(
                  (error) => new InvalidRequestError({ message: error instanceof Error ? error.message : String(error), field: "body" }),
                ),
              ),
            )
            if (bytes.byteLength === 0 || bytes.byteLength > MAX_SPOKEN_AUDIO_BYTES)
              return yield* new InvalidRequestError({
                message: `A recording must be between 1 byte and ${MAX_SPOKEN_AUDIO_BYTES} bytes.`,
                field: "body",
              })
            const connection = yield* connectFor(novaGarb, "transcribe", "transcribe")
            const query = new URL(ctx.request.url, "http://localhost").searchParams
            const name = (query.get("name") ?? "speech.webm").replace(/[^\w.-]+/g, "_").slice(-80) || "speech.webm"
            const heard = yield* call(() => connection.client.transcribe(bytes, name, query.get("language") ?? undefined))
            return yield* HttpServerResponse.json({
              text: heard.text,
              ...(heard.language ? { language: heard.language } : {}),
              seconds: heard.seconds,
            }).pipe(Effect.orDie)
          }),
        )
    }),
  ),
)
