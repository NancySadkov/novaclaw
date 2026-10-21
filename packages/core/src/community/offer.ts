export * as CommunityOffer from "./offer"

import { Context, Effect, Layer } from "effect"
import { eq, sql } from "drizzle-orm"
import { CommunityContacts } from "./contacts"
import { CommunityOfferTable } from "./sql"
import { Database } from "../database/database"
import { InstanceIdentityStore } from "../instance-identity-store"
import { makeGlobalNode } from "../effect/app-node"


export interface Terms {
  readonly kind: "model-server"
  readonly endpoint: string
  readonly models: readonly string[]
  readonly price: string
  readonly payTo: string
}

export interface Unsigned extends Terms {
  readonly from: string
  readonly at: number
}

export interface Signed extends Unsigned {
  readonly signature: string
}

export const MAX_MODELS = 64
export const MAX_FIELD_BYTES = 512

export const MAX_OFFERS = 500

export const PRUNE_SLACK = 100

const DOMAIN = "novaclaw/community/service-offer/1"
const encoder = new TextEncoder()

export const canonicalBytes = (offer: Unsigned): Uint8Array => {
  const parts: Uint8Array[] = []
  const push = (value: string) => {
    const bytes = encoder.encode(value)
    const length = new Uint8Array(4)
    new DataView(length.buffer).setUint32(0, bytes.length, false)
    parts.push(length, bytes)
  }
  push(DOMAIN)
  push(offer.from)
  push(offer.kind)
  push(offer.endpoint)
  push(offer.price)
  push(offer.payTo)
  const at = new Uint8Array(8)
  new DataView(at.buffer).setBigUint64(0, BigInt(Math.trunc(offer.at)), false)
  parts.push(at)
  const count = new Uint8Array(4)
  new DataView(count.buffer).setUint32(0, offer.models.length, false)
  parts.push(count)
  for (const model of offer.models) push(model)

  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

export const isServableEndpoint = (endpoint: string): boolean => {
  // eslint-disable-next-line no-control-regex
  if (!/^[!-~]+$/.test(endpoint)) return false
  try {
    const url = new URL(endpoint)
    if (url.protocol !== "http:" && url.protocol !== "https:") return false
    if (url.hostname === "") return false
    if (url.username !== "" || url.password !== "") return false
    return true
  } catch {
    return false
  }
}

export const isPayableAddress = (payTo: string): boolean => payTo === "" || /^[!-~]+$/.test(payTo)

export const verify = (offer: Signed): boolean => {
  if (typeof offer.signature !== "string" || offer.signature.length === 0) return false
  if (typeof offer.from !== "string" || typeof offer.endpoint !== "string") return false
  if (typeof offer.price !== "string" || offer.kind !== "model-server") return false
  if (typeof offer.payTo !== "string") return false
  if (!Array.isArray(offer.models) || offer.models.some((model) => typeof model !== "string")) return false
  if (!Number.isFinite(offer.at)) return false
  if (offer.models.length > MAX_MODELS) return false
  if (offer.models.some((model) => Buffer.byteLength(model, "utf8") > MAX_FIELD_BYTES)) return false
  for (const field of [offer.endpoint, offer.price, offer.payTo, offer.from])
    if (Buffer.byteLength(field, "utf8") > MAX_FIELD_BYTES) return false
  if (!isServableEndpoint(offer.endpoint)) return false
  if (!isPayableAddress(offer.payTo)) return false
  const signature = Buffer.from(offer.signature, "base64url")
  if (signature.length !== 64) return false
  return InstanceIdentityStore.verifySignature(offer.from, canonicalBytes(offer), signature)
}

const ROW = "self"

export interface Interface {
  readonly publish: (terms: Terms) => Effect.Effect<Signed>
  readonly withdraw: () => Effect.Effect<void>
  readonly mine: () => Effect.Effect<Signed | undefined>
  readonly learn: (offer: Signed) => Effect.Effect<boolean>
  readonly mineStored: () => Effect.Effect<{ readonly offer?: Signed; readonly servable: boolean }>

  readonly known: () => Effect.Effect<ReadonlyArray<Signed>>
}

export class Service extends Context.Service<Service, Interface>()("@novaclaw/v2/CommunityOffer") {}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const identity = yield* InstanceIdentityStore.Service
    const { db } = yield* Database.Service
    const contacts = yield* CommunityContacts.Service

    return Service.of({
      publish: Effect.fn("CommunityOffer.publish")(function* (terms: Terms) {
        const self = (yield* identity.identity()).networkID
        const unsigned: Unsigned = { ...terms, models: [...terms.models], from: self, at: Date.now() }
        const signature = yield* identity.sign(canonicalBytes(unsigned))
        const signed: Signed = { ...unsigned, signature: signature.toString("base64url") }
        yield* db
          .insert(CommunityOfferTable)
          .values({ id: ROW, document: JSON.stringify(signed) })
          .onConflictDoUpdate({ target: CommunityOfferTable.id, set: { document: JSON.stringify(signed) } })
          .run()
          .pipe(Effect.orDie)
        return signed
      }),

      withdraw: Effect.fn("CommunityOffer.withdraw")(function* () {
        yield* db.delete(CommunityOfferTable).where(eq(CommunityOfferTable.id, ROW)).run().pipe(Effect.orDie)
      }),

      learn: Effect.fn("CommunityOffer.learn")(function* (offer: Signed) {
        if (!verify(offer)) return false
        const contact = yield* contacts.get(offer.from)
        if (contact?.blocked === true) return false
        if (offer.from === (yield* identity.identity()).networkID) return false
        if (offer.from === ROW) return false
        yield* db
          .insert(CommunityOfferTable)
          .values({ id: offer.from, document: JSON.stringify(offer) })
          .onConflictDoUpdate({ target: CommunityOfferTable.id, set: { document: JSON.stringify(offer) } })
          .run()
          .pipe(Effect.orDie)

        const held = yield* db.$count(CommunityOfferTable).pipe(Effect.orDie)
        if (held > MAX_OFFERS + PRUNE_SLACK)
          yield* db
            .delete(CommunityOfferTable)
            .where(
              sql`${CommunityOfferTable.id} != ${ROW} AND ${CommunityOfferTable.id} NOT IN (
                SELECT id FROM ${CommunityOfferTable} AS o
                WHERE o.id != ${ROW}
                ORDER BY
                  (SELECT COUNT(*) FROM community_contact c WHERE c.network_id = o.id) DESC,
                  o.time_updated DESC,
                  o.rowid DESC
                LIMIT ${MAX_OFFERS}
              )`,
            )
            .run()
            .pipe(Effect.orDie)
        return true
      }),

      known: Effect.fn("CommunityOffer.known")(function* () {
        const rows = yield* db.select().from(CommunityOfferTable).all().pipe(Effect.orDie)
        const out: Signed[] = []
        for (const row of rows) {
          if (row.id === ROW) continue
          try {
            const parsed = JSON.parse(row.document) as Signed
            if (verify(parsed) && parsed.from === row.id) out.push(parsed)
          } catch {
            /* a corrupted row is not an offer */
          }
        }
        return out
      }),

      mineStored: Effect.fn("CommunityOffer.mineStored")(function* () {
        const row = yield* db
          .select()
          .from(CommunityOfferTable)
          .where(eq(CommunityOfferTable.id, ROW))
          .get()
          .pipe(Effect.orDie)
        if (row === undefined) return { servable: false }
        try {
          const parsed = JSON.parse(row.document) as Signed
          return { offer: parsed, servable: verify(parsed) }
        } catch {
          return { servable: false }
        }
      }),

      mine: Effect.fn("CommunityOffer.mine")(function* () {
        const row = yield* db
          .select()
          .from(CommunityOfferTable)
          .where(eq(CommunityOfferTable.id, ROW))
          .get()
          .pipe(Effect.orDie)
        if (row === undefined) return undefined
        try {
          const parsed = JSON.parse(row.document) as Signed
          if (!verify(parsed)) return undefined

          const self = (yield* identity.identity()).networkID
          if (parsed.from === self) return parsed

          const unsigned: Unsigned = {
            kind: parsed.kind,
            endpoint: parsed.endpoint,
            models: [...parsed.models],
            price: parsed.price,
            payTo: parsed.payTo,
            from: self,
            at: Date.now(),
          }
          const signature = yield* identity.sign(canonicalBytes(unsigned))
          const resigned: Signed = { ...unsigned, signature: signature.toString("base64url") }
          yield* db
            .update(CommunityOfferTable)
            .set({ document: JSON.stringify(resigned) })
            .where(eq(CommunityOfferTable.id, ROW))
            .run()
            .pipe(Effect.orDie)
          return resigned
        } catch {
          return undefined
        }
      }),
    })
  }),
)

export const node = makeGlobalNode({
  service: Service,
  layer,
  deps: [Database.node, InstanceIdentityStore.node, CommunityContacts.node],
})
