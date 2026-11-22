export * as CommunityAnnouncement from "./announcement"

import { createHash, sign as edSign, type KeyObject } from "node:crypto"
import { desc, eq, notInArray } from "drizzle-orm"
import { Context, Effect, Layer } from "effect"
import { Database } from "../database/database"
import { makeGlobalNode } from "../effect/app-node"
import { InstanceIdentityStore } from "../instance-identity-store"
import { CommunityAnnouncementTable } from "./sql"

export const PROJECT_KEYS: readonly string[] = ["nid_Xfsok7x-89DWxjAWTDl7E0FNDx7wrkihde6gYvmSHwE"]

export const MAX_TITLE_BYTES = 200

export const MAX_BODY_BYTES = 8 * 1024

export const MAX_HELD = 100

export const MAX_PER_ANSWER = 20

export const MAX_FUTURE_SKEW_MS = 24 * 60 * 60 * 1000

export interface Unsigned {
  readonly key: string
  readonly at: number
  readonly title: string
  readonly body: string
}

export interface Signed extends Unsigned {
  readonly signature: string
}

export interface Stored extends Signed {
  readonly id: string
  readonly receivedAt: number
}

export type Rejection = "malformed" | "unknown-key" | "forged" | "duplicate"

const DOMAIN = "novaclaw/announcement/1"

const encoder = new TextEncoder()

export const canonicalBytes = (announcement: Unsigned): Uint8Array => {
  const parts: Uint8Array[] = []
  const push = (value: string) => {
    const bytes = encoder.encode(value)
    const length = new Uint8Array(4)
    new DataView(length.buffer).setUint32(0, bytes.length, false)
    parts.push(length, bytes)
  }
  push(DOMAIN)
  push(announcement.key)
  const at = new Uint8Array(8)
  new DataView(at.buffer).setBigUint64(0, BigInt(Math.trunc(announcement.at)), false)
  parts.push(at)
  push(announcement.title)
  push(announcement.body)
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

export const idOf = (announcement: Signed): string =>
  createHash("sha256").update(canonicalBytes(announcement)).digest("hex")

export const sign = (unsigned: Unsigned, privateKey: KeyObject): Signed => ({
  ...unsigned,
  signature: edSign(null, Buffer.from(canonicalBytes(unsigned)), privateKey).toString("base64url"),
})

const wellFormed = (candidate: unknown): candidate is Signed => {
  if (typeof candidate !== "object" || candidate === null) return false
  const value = candidate as Record<string, unknown>
  if (typeof value.key !== "string" || typeof value.signature !== "string") return false
  if (typeof value.title !== "string" || typeof value.body !== "string") return false
  if (typeof value.at !== "number" || !Number.isSafeInteger(value.at) || value.at <= 0) return false
  if (Buffer.byteLength(value.title, "utf8") > MAX_TITLE_BYTES) return false
  if (Buffer.byteLength(value.body, "utf8") > MAX_BODY_BYTES) return false
  return value.title.trim() !== "" || value.body.trim() !== ""
}

export const check = (
  candidate: unknown,
  keys: readonly string[] = PROJECT_KEYS,
  now: number = Date.now(),
): Rejection | undefined => {
  if (!wellFormed(candidate)) return "malformed"
  if (candidate.at > now + MAX_FUTURE_SKEW_MS) return "malformed"
  if (!keys.includes(candidate.key)) return "unknown-key"
  const signature = Buffer.from(candidate.signature, "base64url")
  if (signature.length !== 64) return "forged"
  if (!InstanceIdentityStore.verifySignature(candidate.key, canonicalBytes(candidate), signature)) return "forged"
  return undefined
}

export interface Interface {
  readonly receive: (candidate: unknown) => Effect.Effect<{ readonly stored: Stored } | { readonly rejected: Rejection }>
  readonly latest: (limit?: number) => Effect.Effect<ReadonlyArray<Stored>>
}

export class Service extends Context.Service<Service, Interface>()("@novaclaw/v2/CommunityAnnouncement") {}

const rowStored = (row: typeof CommunityAnnouncementTable.$inferSelect): Stored => ({
  id: row.id,
  key: row.key,
  at: row.claimed_at,
  title: row.title,
  body: row.body,
  signature: row.signature,
  receivedAt: row.received_at,
})

export const layerWith = (options: { readonly keys?: readonly string[] } = {}) =>
  Layer.effect(
    Service,
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const keys = options.keys ?? PROJECT_KEYS

      return Service.of({
        receive: Effect.fn("CommunityAnnouncement.receive")(function* (candidate: unknown) {
          const rejection = check(candidate, keys)
          if (rejection !== undefined) return { rejected: rejection }
          const announcement = candidate as Signed
          const id = idOf(announcement)
          const receivedAt = Date.now()
          const inserted = yield* db
            .insert(CommunityAnnouncementTable)
            .values({
              id,
              key: announcement.key,
              claimed_at: announcement.at,
              title: announcement.title,
              body: announcement.body,
              signature: announcement.signature,
              received_at: receivedAt,
            })
            .onConflictDoNothing()
            .returning({ id: CommunityAnnouncementTable.id })
            .all()
            .pipe(Effect.orDie)
          if (inserted.length === 0) return { rejected: "duplicate" as const }

          const keep = db
            .select({ id: CommunityAnnouncementTable.id })
            .from(CommunityAnnouncementTable)
            .orderBy(desc(CommunityAnnouncementTable.claimed_at), desc(CommunityAnnouncementTable.id))
            .limit(MAX_HELD)
          yield* db
            .delete(CommunityAnnouncementTable)
            .where(notInArray(CommunityAnnouncementTable.id, keep))
            .run()
            .pipe(Effect.orDie)

          const kept = yield* db
            .select()
            .from(CommunityAnnouncementTable)
            .where(eq(CommunityAnnouncementTable.id, id))
            .get()
            .pipe(Effect.orDie)
          if (kept === undefined) return { rejected: "duplicate" as const }
          return { stored: rowStored(kept) }
        }),

        latest: Effect.fn("CommunityAnnouncement.latest")(function* (limit = MAX_PER_ANSWER) {
          const rows = yield* db
            .select()
            .from(CommunityAnnouncementTable)
            .orderBy(desc(CommunityAnnouncementTable.claimed_at), desc(CommunityAnnouncementTable.id))
            .limit(Math.max(1, Math.min(MAX_HELD, Math.trunc(limit))))
            .all()
            .pipe(Effect.orDie)
          return rows.filter((row) => keys.includes(row.key)).map(rowStored)
        }),
      })
    }),
  )

export const layer = layerWith()

export const node = makeGlobalNode({ service: Service, layer, deps: [Database.node] })
