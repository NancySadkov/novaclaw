export * as CommunityMessage from "./message"

import { CommunityTopic } from "./topic"
import { Effect, Schema } from "effect"
import { InstanceIdentityStore } from "../instance-identity-store"


export interface Unsigned {
  readonly channel: string
  readonly author: string
  readonly at: number
  readonly body: string
}

export interface Signed extends Unsigned {
  readonly signature: string
}

export interface Proven extends Signed {
  readonly nonce: number
}

export class MessageError extends Schema.TaggedErrorClass<MessageError>()("CommunityMessage.MessageError", {
  message: Schema.String,
}) {}

const DOMAIN = "novaclaw/community/channel-message/1"

const encoder = new TextEncoder()

export const canonicalBytes = (message: Unsigned): Uint8Array => {
  const parts: Uint8Array[] = []
  const push = (value: string) => {
    const bytes = encoder.encode(value)
    const length = new Uint8Array(4)
    new DataView(length.buffer).setUint32(0, bytes.length, false)
    parts.push(length, bytes)
  }
  push(DOMAIN)
  push(message.channel)
  push(message.author)
  const at = new Uint8Array(8)
  new DataView(at.buffer).setBigUint64(0, BigInt(Math.trunc(message.at)), false)
  parts.push(at)
  push(message.body)

  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

export const sign = Effect.fn("CommunityMessage.sign")(function* (input: {
  readonly channel: string
  readonly body: string
  readonly at?: number
}) {
  const store = yield* InstanceIdentityStore.Service
  const identity = yield* store.identity()
  const unsigned: Unsigned = {
    channel: input.channel,
    author: identity.networkID,
    at: input.at ?? Date.now(),
    body: input.body,
  }
  const signature = yield* store.sign(canonicalBytes(unsigned))
  return { ...unsigned, signature: Buffer.from(signature).toString("base64url") } satisfies Signed
})

export const verify = (message: Signed): boolean => {
  if (typeof message.signature !== "string" || message.signature.length === 0) return false
  if (typeof message.author !== "string" || typeof message.channel !== "string") return false
  if (typeof message.body !== "string" || !Number.isFinite(message.at)) return false
  const signature = Buffer.from(message.signature, "base64url")
  if (signature.length !== 64) return false
  return InstanceIdentityStore.verifySignature(message.author, canonicalBytes(message), signature)
}

export const verifyOn = (channel: string, message: Signed): boolean =>
  CommunityTopic.canonical(message.channel) === CommunityTopic.canonical(channel) && verify(message)
