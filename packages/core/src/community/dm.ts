export * as CommunityDirect from "./dm"

import { createHash } from "node:crypto"
import { and, desc, eq, sql } from "drizzle-orm"
import { Context, Effect, Layer } from "effect"
import { CommunityDirectMessageTable } from "./dm.sql"
import { CommunitySeal } from "./seal"
import { CommunityWork } from "./work"
import { CommunityContacts } from "./contacts"
import { Database } from "../database/database"
import { makeGlobalNode } from "../effect/app-node"
import { InstanceIdentityStore } from "../instance-identity-store"


export type Kind = "operator" | "agent"

export const KINDS: readonly Kind[] = ["operator", "agent"]

export const isKind = (value: unknown): value is Kind => value === "operator" || value === "agent"

export interface Unsigned {
  readonly to: string
  readonly from: string
  readonly kind: Kind
  readonly at: number
  readonly sealed: CommunitySeal.Envelope
}

export interface Signed extends Unsigned {
  readonly signature: string
}

export interface Proven extends Signed {
  readonly nonce: number
}

export interface Stored {
  readonly id: string
  readonly peer: string
  readonly direction: "in" | "out"
  readonly kind: Kind
  readonly body: string
  readonly at: number
  readonly receivedAt: number
}

export type Rejection =
  | "unverified"
  | "unproven"
  | "not-for-us"
  | "unreadable"
  | "duplicate"
  | "too-large"
  | "blocked"

export const MAX_BODY_BYTES = 8 * 1024

export const MAX_DIRECT_MESSAGES = 20_000

export const PRUNE_SLACK = 500

const DOMAIN = "novaclaw/community/direct-message-envelope/2"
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
  push(message.to)
  push(message.from)
  push(message.kind)
  const at = new Uint8Array(8)
  new DataView(at.buffer).setBigUint64(0, BigInt(Math.trunc(message.at)), false)
  parts.push(at)
  push(message.sealed.epk)
  push(message.sealed.iv)
  push(message.sealed.ct)

  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

const DELIVERY_DOMAIN = "novaclaw/community/delivery/1"

export interface UnsignedDelivery {
  readonly recipient: string
  readonly sender: string
  readonly message: string
  readonly at: number
}

export interface SignedDelivery extends UnsignedDelivery {
  readonly signature: string
}

export const deliveryBytes = (input: UnsignedDelivery): Uint8Array => {
  const parts: Uint8Array[] = []
  const push = (value: string) => {
    const bytes = encoder.encode(value)
    const length = new Uint8Array(4)
    new DataView(length.buffer).setUint32(0, bytes.length, false)
    parts.push(length, bytes)
  }
  push(DELIVERY_DOMAIN)
  push(input.recipient)
  push(input.sender)
  push(input.message)
  const at = new Uint8Array(8)
  new DataView(at.buffer).setBigUint64(0, BigInt(Math.trunc(input.at)), false)
  parts.push(at)
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

export const verifyDelivery = (
  ack: SignedDelivery,
  expected: { readonly recipient: string; readonly sender: string; readonly message: string },
): boolean => {
  if (typeof ack.signature !== "string" || ack.signature.length === 0) return false
  if (ack.recipient !== expected.recipient) return false
  if (ack.sender !== expected.sender) return false
  if (ack.message !== expected.message) return false
  if (!Number.isSafeInteger(ack.at) || ack.at < 0) return false
  const signature = Buffer.from(ack.signature, "base64url")
  if (signature.length !== 64) return false
  return InstanceIdentityStore.verifySignature(ack.recipient, deliveryBytes(ack), signature)
}

export const verify = (message: Signed): boolean => {
  if (typeof message.signature !== "string" || message.signature.length === 0) return false
  if (typeof message.to !== "string" || typeof message.from !== "string") return false
  if (!isKind(message.kind)) return false
  if (!Number.isFinite(message.at)) return false
  const sealed = message.sealed
  if (typeof sealed?.epk !== "string" || typeof sealed?.iv !== "string" || typeof sealed?.ct !== "string")
    return false
  const signature = Buffer.from(message.signature, "base64url")
  if (signature.length !== 64) return false
  return InstanceIdentityStore.verifySignature(message.from, canonicalBytes(message), signature)
}

export const messageID = (message: Signed): string =>
  createHash("sha256").update(canonicalBytes(message)).digest("hex")

export interface Interface {
  readonly compose: (input: {
    readonly to: string
    readonly sealingKey: string
    readonly sealingSignature: string
    readonly body: string
    readonly kind?: Kind
  }) => Effect.Effect<{ readonly message: Proven; readonly stored: Stored } | { readonly rejected: Rejection }>
  readonly receive: (
    message: Proven,
  ) => Effect.Effect<{ readonly stored: Stored } | { readonly rejected: Rejection }>
  readonly history: (peer: string, limit?: number) => Effect.Effect<ReadonlyArray<Stored>>
  readonly conversations: () => Effect.Effect<ReadonlyArray<string>>
}

export class Service extends Context.Service<Service, Interface>()("@novaclaw/v2/CommunityDirect") {}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const { db } = yield* Database.Service
    const identity = yield* InstanceIdentityStore.Service
    const contacts = yield* CommunityContacts.Service

    const rowStored = (row: typeof CommunityDirectMessageTable.$inferSelect): Stored => ({
      id: row.id,
      peer: row.peer,
      direction: row.direction === "out" ? "out" : "in",
      kind: isKind(row.kind) ? row.kind : "operator",
      body: row.body,
      at: row.claimed_at,
      receivedAt: row.received_at,
    })

    const keep = Effect.fn("CommunityDirect.keep")(function* (input: {
      readonly message: Signed
      readonly peer: string
      readonly direction: "in" | "out"
      readonly body: string
    }) {
      const id = messageID(input.message)
      const receivedAt = Date.now()
      const inserted = yield* db
        .insert(CommunityDirectMessageTable)
        .values({
          id,
          peer: input.peer,
          direction: input.direction,
          kind: input.message.kind,
          body: input.body,
          claimed_at: input.message.at,
          received_at: receivedAt,
          signature: input.message.signature,
        })
        .onConflictDoNothing()
        .returning({ id: CommunityDirectMessageTable.id })
        .all()
        .pipe(Effect.orDie)
      if (inserted.length === 0) return undefined

      const held = yield* db.$count(CommunityDirectMessageTable).pipe(Effect.orDie)
      if (held > MAX_DIRECT_MESSAGES + PRUNE_SLACK)
        yield* db
          .delete(CommunityDirectMessageTable)
          .where(
            sql`${CommunityDirectMessageTable.id} NOT IN (
              SELECT id FROM ${CommunityDirectMessageTable} AS m
              ORDER BY
                (SELECT COUNT(*) FROM community_contact c WHERE c.network_id = m.peer) DESC,
                m.received_at DESC,
                m.rowid DESC
              LIMIT ${MAX_DIRECT_MESSAGES}
            )`,
          )
          .run()
          .pipe(Effect.orDie)

      return {
        id,
        peer: input.peer,
        direction: input.direction,
        kind: input.message.kind,
        body: input.body,
        at: input.message.at,
        receivedAt,
      } satisfies Stored
    })

    return Service.of({
      compose: Effect.fn("CommunityDirect.compose")(function* (input) {
        if (Buffer.byteLength(input.body, "utf8") > MAX_BODY_BYTES) return { rejected: "too-large" as const }
        if (!InstanceIdentityStore.verifySealingKey(input.to, input.sealingKey, input.sealingSignature))
          return { rejected: "unverified" as const }

        const self = (yield* identity.identity()).networkID
        const sealed = CommunitySeal.seal(
          input.sealingKey,
          input.body,
          CommunitySeal.envelopeAAD(self, input.to),
        )
        if (sealed === undefined) return { rejected: "unverified" as const }
        const unsigned: Unsigned = { to: input.to, from: self, kind: input.kind ?? "operator", at: Date.now(), sealed }
        const signature = yield* identity.sign(canonicalBytes(unsigned))
        const signed: Signed = { ...unsigned, signature: signature.toString("base64url") }
        const proven = CommunityWork.prove(signed)
        if (proven === undefined) return { rejected: "unproven" as const }

        const stored = yield* keep({ message: signed, peer: input.to, direction: "out", body: input.body })
        return stored === undefined
          ? { rejected: "duplicate" as const }
          : { message: proven, stored }
      }),

      receive: Effect.fn("CommunityDirect.receive")(function* (message: Proven) {
        if (!CommunityWork.verify(message.signature, message.nonce)) return { rejected: "unproven" as const }
        if (!verify(message)) return { rejected: "unverified" as const }

        const self = (yield* identity.identity()).networkID
        if (message.to !== self) return { rejected: "not-for-us" as const }

        const contact = yield* contacts.get(message.from)
        if (contact?.blocked === true) return { rejected: "blocked" as const }

        const body = yield* identity.openSealed(message.sealed, { from: message.from, to: message.to })
        if (body === undefined) return { rejected: "unreadable" as const }
        if (Buffer.byteLength(body, "utf8") > MAX_BODY_BYTES) return { rejected: "too-large" as const }

        const stored = yield* keep({ message, peer: message.from, direction: "in", body })
        return stored === undefined ? { rejected: "duplicate" as const } : { stored }
      }),

      history: Effect.fn("CommunityDirect.history")(function* (peer: string, limit = 200) {
        const rows = yield* db
          .select()
          .from(CommunityDirectMessageTable)
          .where(eq(CommunityDirectMessageTable.peer, peer))
          .orderBy(desc(CommunityDirectMessageTable.received_at), desc(CommunityDirectMessageTable.id))
          .limit(limit)
          .all()
          .pipe(Effect.orDie)
        return rows.map(rowStored)
      }),

      conversations: Effect.fn("CommunityDirect.conversations")(function* () {
        const rows = yield* db
          .select({ peer: CommunityDirectMessageTable.peer, at: sql<number>`max(received_at)` })
          .from(CommunityDirectMessageTable)
          .groupBy(CommunityDirectMessageTable.peer)
          .orderBy(desc(sql`max(received_at)`))
          .all()
          .pipe(Effect.orDie)
        return rows.map((row) => row.peer)
      }),
    })
  }),
)

export const node = makeGlobalNode({
  service: Service,
  layer,
  deps: [Database.node, InstanceIdentityStore.node, CommunityContacts.node],
})
