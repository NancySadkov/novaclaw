export * as DeviceLink from "./device-link"

import { createHash } from "node:crypto"
import { Context, Effect, Layer, Schema } from "effect"
import type { Origin } from "@novaclaw/schema/prompt"

export const CAPABILITIES = ["shell", "files", "upload", "download", "desktop"] as const
export type Capability = (typeof CAPABILITIES)[number]

export const PLATFORMS = ["desktop", "browser", "android", "ios"] as const
export type Platform = (typeof PLATFORMS)[number]

export const ACTIONS = {
  shell: ["run"],
  files: ["ls", "read", "write"],
  upload: ["pick"],
  download: ["save"],
  desktop: ["desktop"],
} as const satisfies Record<Capability, readonly string[]>

export const DEFAULT_TIMEOUT_MS = 2 * 60 * 1000
export const MAX_TIMEOUT_MS = 10 * 60 * 1000
export const UPLOAD_TIMEOUT_MS = 5 * 60 * 1000
export const MAX_OUTPUT_BYTES = 1024 * 1024
export const MAX_FILE_BYTES = 20 * 1024 * 1024
export const PING_INTERVAL_MS = 10_000
export const SILENCE_LIMIT_MS = 30_000
export const MAX_FRAME_BYTES = 32 * 1024 * 1024

export const OUTPUT_FRAME_SOURCE = "output from the operator's device"

export const deviceID = (key: string): string => "dev_" + createHash("sha256").update(key).digest("hex").slice(0, 8)

const CapabilitySchema = Schema.Literals(CAPABILITIES)

export const Hello = Schema.Struct({
  type: Schema.Literal("hello"),
  key: Schema.String.check(Schema.isMinLength(8), Schema.isMaxLength(200)),
  label: Schema.String.check(Schema.isMaxLength(80)),
  platform: Schema.Literals(PLATFORMS),
  capabilities: Schema.Array(CapabilitySchema),
})
export type Hello = typeof Hello.Type

export const Result = Schema.Struct({
  type: Schema.Literal("result"),
  id: Schema.String,
  ok: Schema.Boolean,
  output: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
  data: Schema.optional(Schema.String),
  exitCode: Schema.optional(Schema.Number),
})
export type Result = typeof Result.Type

export const Pong = Schema.Struct({ type: Schema.Literal("pong") })

export const ClientFrame = Schema.Union([Hello, Result, Pong])
export type ClientFrame = typeof ClientFrame.Type

export interface Welcome {
  readonly type: "welcome"
  readonly deviceID: string
  readonly enabled: readonly Capability[]
  readonly disclose: boolean
}
export interface Call {
  readonly type: "call"
  readonly id: string
  readonly capability: Capability
  readonly action: string
  readonly args: Readonly<Record<string, unknown>>
  readonly timeoutMs: number
  readonly agent: string
}
export interface Cancel {
  readonly type: "cancel"
  readonly id: string
}
export interface ConsentChanged {
  readonly type: "consent"
  readonly enabled: readonly Capability[]
}
export interface Ping {
  readonly type: "ping"
}
export type ServerFrame = Welcome | Call | Cancel | ConsentChanged | Ping

export const decodeClientFrame = (text: string): ClientFrame | undefined => {
  if (text.length > MAX_FRAME_BYTES) return undefined
  try {
    return Schema.decodeUnknownSync(ClientFrame)(JSON.parse(text))
  } catch {
    return undefined
  }
}

export interface Device {
  readonly id: string
  readonly label: string
  readonly platform: Platform
  readonly offered: readonly Capability[]
  readonly enabled: readonly Capability[]
}

export interface CallRequest {
  readonly sessionID: string
  readonly device?: string
  readonly capability: Capability
  readonly action: string
  readonly args: Readonly<Record<string, unknown>>
  readonly timeoutMs?: number
  readonly agent: string
}

export type CallOutcome =
  | {
      readonly ok: true
      readonly output: string
      readonly name?: string
      readonly data?: string
      readonly exitCode?: number
    }
  | { readonly ok: false; readonly error: string }

export interface Interface {
  readonly devices: () => Effect.Effect<ReadonlyArray<Device>>
  readonly call: (request: CallRequest) => Effect.Effect<CallOutcome>
}

export class Service extends Context.Service<Service, Interface>()("@novaclaw/v2/DeviceLink") {}

export const none: Interface = {
  devices: () => Effect.succeed([]),
  call: () => Effect.succeed({ ok: false, error: "No device is connected to this server." }),
}

export const noneLayer = Layer.succeed(Service, Service.of(none))

export const capabilityOf = (action: string): Capability | undefined =>
  CAPABILITIES.find((capability) => (ACTIONS[capability] as readonly string[]).includes(action))

export const pick = (
  devices: ReadonlyArray<Device>,
  requested: string | undefined,
  capability: Capability,
): { readonly device: Device } | { readonly refused: string } => {
  if (devices.length === 0) return { refused: "No device is connected to this server right now." }
  if (requested !== undefined) {
    const device = devices.find((entry) => entry.id === requested)
    if (device === undefined)
      return { refused: `Device ${requested} is not connected. Connected: ${devices.map((entry) => entry.id).join(", ")}.` }
    return admits(device, capability)
  }
  const able = devices.filter((entry) => entry.enabled.includes(capability))
  if (able.length === 1) return { device: able[0]! }
  if (able.length > 1)
    return {
      refused: `More than one connected device can do ${capability}: ${able.map((entry) => `${entry.id} (${entry.label})`).join(", ")}. Name one.`,
    }
  return admits(devices[0]!, capability)
}

const admits = (device: Device, capability: Capability) => {
  if (device.enabled.includes(capability)) return { device }
  if (device.offered.includes(capability))
    return { refused: `The owner of ${device.label} has switched ${capability} off for this server.` }
  return {
    refused: `${device.label} is a ${device.platform} client and cannot offer ${capability}. It offers: ${device.offered.join(", ") || "nothing"}.`,
  }
}

export const available = Effect.gen(function* () {
  const link = yield* Service
  const devices = yield* link.devices()
  if (devices.some((device) => device.enabled.length > 0)) return true as const
  return {
    unavailable:
      devices.length === 0
        ? "No device is connected to this server. It becomes usable when someone connects a NovaClaw client from another box."
        : "Every connected device has its capabilities switched off by its owner.",
  }
})

export const refusalForOrigin = (origin: Origin | undefined): string | undefined => {
  if (origin === undefined || origin.via === "agent" || origin.via === "operator") return undefined
  if (origin.via === "swarm")
    return "This turn was started by a message from another instance over the Swarm. Swarm peers never reach the operator's device, so nothing ran there."
  if (origin.trust !== "operator")
    return `This turn was started by a ${origin.trust} message on ${origin.driver}. Only the operator, or an agent working for them, may use their device, so nothing ran there.`
  return undefined
}
