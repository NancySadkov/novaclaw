import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/unstable/httpapi"
import { InvalidRequestError } from "../errors"

export const NOVAGARB_UNAVAILABLE_KIND = "novagarb-unavailable"
export const MAX_SPOKEN_AUDIO_BYTES = 64 * 1024 * 1024
export const MAX_EMOTION_AVATAR_BYTES = 16 * 1024 * 1024
export const MAX_EMOTION_SET_BYTES = 512 * 1024 * 1024

export const NovaGarbCapability = Schema.Struct({
  ready: Schema.Boolean,
  reason: Schema.optional(Schema.String).annotate({ description: "Why it cannot be used right now, in plain words." }),
}).annotate({ identifier: "NovaGarbCapability" })

export const NovaGarbVoice = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  engine: Schema.String,
  kind: Schema.String.annotate({ description: "builtin, cloned or trained." }),
  language: Schema.optional(Schema.String),
}).annotate({ identifier: "NovaGarbVoice" })

export const NovaGarbVoiceStyle = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  engine: Schema.String.annotate({ description: "The speech engine this delivery belongs to; a voice names its engine too." }),
  kind: Schema.optional(Schema.String).annotate({ description: "'mood' for an emotion the voice can speak in, 'preset' for a general manner of speaking." }),
  note: Schema.optional(Schema.String),
}).annotate({ identifier: "NovaGarbVoiceStyle" })

export const NovaGarbStatus = Schema.Struct({
  state: Schema.Literals(["off", "connected", "unavailable"]).annotate({
    description:
      "'off': the user has not turned NovaGarb on. 'connected': a NovaGarb answers. 'unavailable': turned on, but none answers; `reason` says why.",
  }),
  url: Schema.optional(Schema.String),
  version: Schema.optional(Schema.String),
  reason: Schema.optional(Schema.String),
  sameComputer: Schema.optional(Schema.Boolean),
  capabilities: Schema.Record(Schema.String, NovaGarbCapability).annotate({
    description: "What NovaGarb can do right now, by kind: image, edit, video, music, sound, speak, transcribe, describe, train-image, train-music, train-voice.",
  }),
  voices: Schema.Array(NovaGarbVoice),
  defaultVoice: Schema.optional(Schema.String),
  styles: Schema.Array(NovaGarbVoiceStyle).annotate({ description: "The deliveries a speak request can name, each for one speech engine." }),
}).annotate({ identifier: "NovaGarbStatus" })

export const NovaGarbSpeakRequest = Schema.Struct({
  text: Schema.String.annotate({ description: "What to say. Markdown is read as prose: code blocks, links and marks are left out." }),
  voice: Schema.optional(Schema.String).annotate({ description: "A voice id or name from the status; unset uses NovaGarb's default voice." }),
  style: Schema.optional(Schema.String).annotate({ description: "A delivery id from the status; one the studio no longer offers is left out, never an error." }),
  emotion: Schema.optional(Schema.String).annotate({
    description: "The emotion state of the text, as read for the reply. NovaGarb turns it into what the speaking voice accepts and it then leads the style; a state NovaGarb does not list leaves the style in place.",
  }),
}).annotate({ identifier: "NovaGarbSpeakRequest" })

export const NovaGarbTranscript = Schema.Struct({
  text: Schema.String,
  language: Schema.optional(Schema.String),
  seconds: Schema.Finite,
}).annotate({ identifier: "NovaGarbTranscript" })

export const NovaGarbEmotionFaces = Schema.Struct({
  faces: Schema.Array(Schema.String).annotate({ description: "The emotion states this agent has a picture for." }),
  version: Schema.optional(Schema.String).annotate({
    description: "Changes whenever the set does. Name it as ?v= when asking for a picture, and the answer may be kept for good.",
  }),
  running: Schema.Boolean,
  done: Schema.Finite,
  total: Schema.Finite,
  message: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String).annotate({ description: "Why the last run failed, in plain words." }),
}).annotate({ identifier: "NovaGarbEmotionFaces" })

export const NovaGarbGroup = HttpApiGroup.make("server.novagarb")
  .add(
    HttpApiEndpoint.get("novagarb.status", "/api/novagarb/status", {
      success: NovaGarbStatus,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.novagarb.status",
        summary: "Whether a NovaGarb media studio is connected",
        description:
          "The connection to NovaGarb as this instance last saw it, refreshed when stale. Never fails: an instance without NovaGarb answers 'off' or 'unavailable' with the reason.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.post("novagarb.check", "/api/novagarb/check", {
      success: NovaGarbStatus,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.novagarb.check",
        summary: "Look for NovaGarb again now",
        description: "Probes NovaGarb at once, ignoring the retry wait, and returns the fresh status.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.post("novagarb.speak", "/api/novagarb/speak", {
      payload: NovaGarbSpeakRequest,
      success: Schema.Uint8Array.pipe(HttpApiSchema.asUint8Array()),
      error: InvalidRequestError,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.novagarb.speak",
        summary: "Read a text aloud",
        description: "Speech for a chat reply, as WAV bytes. A 400 of kind 'novagarb-unavailable' carries the reason NovaGarb cannot speak.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.post("novagarb.transcribe", "/api/novagarb/transcribe", {
      query: Schema.Struct({
        name: Schema.optional(Schema.String).annotate({ description: "File name of the recording; its extension tells the format." }),
        language: Schema.optional(Schema.String).annotate({ description: "Language of the speech as two letters; unset detects it." }),
      }),
      payload: Schema.Uint8Array.pipe(HttpApiSchema.asUint8Array()),
      success: NovaGarbTranscript,
      error: InvalidRequestError,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.novagarb.transcribe",
        summary: "Turn a spoken message into text",
        description: "The words of a recording made with the chat's microphone button. The body is the recording as the browser made it.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.get("novagarb.emotions.status", "/api/novagarb/emotions/:agentID", {
      params: { agentID: Schema.String },
      success: NovaGarbEmotionFaces,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.novagarb.emotions.status",
        summary: "Which emotion pictures an agent has",
        description: "The emotion states one agent has a picture for, and how far a running pre-generation is.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.post("novagarb.emotions.start", "/api/novagarb/emotions/:agentID", {
      params: { agentID: Schema.String },
      query: Schema.Struct({
        subject: Schema.optional(Schema.String).annotate({ description: "Who is in the picture, in a word or two; unset means a woman." }),
        name: Schema.optional(Schema.String).annotate({ description: "The agent's name, for NovaGarb's job list and its folder." }),
      }),
      payload: Schema.Uint8Array.pipe(HttpApiSchema.asUint8Array()),
      success: NovaGarbEmotionFaces,
      error: InvalidRequestError,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.novagarb.emotions.start",
        summary: "Draw an agent's avatar in every emotion state",
        description: "Hands the avatar, as PNG bytes, to NovaGarb, which redraws it once per emotion state. The pictures replace the agent's earlier ones when the run ends. A 400 of kind 'novagarb-unavailable' carries the reason NovaGarb cannot draw them.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.put("novagarb.emotions.upload", "/api/novagarb/emotions/:agentID", {
      params: { agentID: Schema.String },
      payload: Schema.Uint8Array.pipe(HttpApiSchema.asUint8Array()),
      success: NovaGarbEmotionFaces,
      error: InvalidRequestError,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.novagarb.emotions.upload",
        summary: "Give an agent a ready-made emotion set",
        description: "Takes a zip of PNG, JPEG or WebP pictures named after emotion states (happy.webp, eye-roll.jpg), wherever they sit in it, and makes it the agent's emotion set. Anything else in the zip is left out. The set is kept as one zip on the instance and each picture is read out of it when asked for. No NovaGarb is needed. A 400 when the zip holds no such picture.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.get("novagarb.emotions.download", "/api/novagarb/emotion-set/:agentID", {
      params: { agentID: Schema.String },
      success: Schema.Uint8Array.pipe(HttpApiSchema.asUint8Array()),
      error: InvalidRequestError,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.novagarb.emotions.download",
        summary: "An agent's emotion set as one zip",
        description: "The agent's emotion set as the zip it is kept in, to retouch or to share. A 400 when the agent has none.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.get("novagarb.emotions.face", "/api/novagarb/emotions/:agentID/:state", {
      params: { agentID: Schema.String, state: Schema.String },
      query: Schema.Struct({
        v: Schema.optional(Schema.String).annotate({ description: "The set's version from the status. When it is the current one, the picture is sent to be kept for good." }),
      }),
      success: Schema.Uint8Array.pipe(HttpApiSchema.asUint8Array()),
      error: InvalidRequestError,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.novagarb.emotions.face",
        summary: "An agent's avatar in one emotion state",
        description: "One agent's avatar in one emotion state, as the PNG, JPEG or WebP the set holds. Asked for with the set's current version (?v=), it may be cached for good: a changed set has another version, so another address. Without it, or with an old one, the answer is not cached. A 400 when the agent has no picture for it.",
      }),
    ),
  )
  .annotateMerge(
    OpenApi.annotations({
      title: "novagarb",
      description: "The optional NovaGarb media studio: its connection, a voice for replies and ears for spoken messages.",
    }),
  )
