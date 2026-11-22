export * as CommunityPeers from "./peers"

import { and, desc, eq, sql } from "drizzle-orm"
import { Context, Effect, Layer } from "effect"
import { CommunityContacts } from "./contacts"
import { CommunityPeerTable } from "./sql"
import { Database } from "../database/database"
import { makeGlobalNode } from "../effect/app-node"
import { CommunityRoute } from "./route"
import { InstanceIdentityStore } from "../instance-identity-store"


export interface Peer {
  readonly networkID: string
  readonly routes: readonly string[]
  readonly lastSeenAt?: number
  readonly source: string
  readonly introducedBy?: string
  readonly verifiedAt?: number
  readonly name?: string
}

export const MAX_PEERS = 500

export const PX_SAMPLE = 32

export const MAX_ROUTES_PER_PEER = 8

export interface Interface {
  readonly list: () => Effect.Effect<ReadonlyArray<Peer>>
  readonly get: (networkID: string) => Effect.Effect<Peer | undefined>
  readonly learn: (
    networkID: string,
    routes: readonly string[],
    source?: string,
    introducedBy?: string,
  ) => Effect.Effect<boolean>
  readonly seen: (networkID: string) => Effect.Effect<boolean>
  readonly verified: (networkID: string, name: string) => Effect.Effect<boolean>
  readonly sample: (limit?: number) => Effect.Effect<ReadonlyArray<Peer>>
}

export class Service extends Context.Service<Service, Interface>()("@novaclaw/v2/CommunityPeers") {}

const rowPeer = (row: typeof CommunityPeerTable.$inferSelect): Peer => ({
  networkID: row.network_id,
  routes: row.routes ?? [],
  ...(row.last_seen_at === null ? {} : { lastSeenAt: row.last_seen_at }),
  source: row.source,
  ...(row.introduced_by === null ? {} : { introducedBy: row.introduced_by }),
  ...(row.verified_at === null ? {} : { verifiedAt: row.verified_at }),
  ...(row.name === null || row.name === "" ? {} : { name: row.name }),
})

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const { db } = yield* Database.Service
    const identity = yield* InstanceIdentityStore.Service
    const contacts = yield* CommunityContacts.Service

    const all = () =>
      db
        .select()
        .from(CommunityPeerTable)
        .orderBy(desc(sql`coalesce(${CommunityPeerTable.last_seen_at}, 0)`), desc(sql`rowid`))
        .all()
        .pipe(Effect.orDie)

    const evict = () =>
      db
        .delete(CommunityPeerTable)
        .where(
          sql`${CommunityPeerTable.network_id} NOT IN (
            SELECT network_id FROM ${CommunityPeerTable}
            ORDER BY
              CASE WHEN network_id IN (SELECT subject FROM community_observation) THEN 0 ELSE 1 END,
              coalesce(last_seen_at, 0) DESC,
              rowid DESC
            LIMIT ${MAX_PEERS}
          )`,
        )
        .run()
        .pipe(Effect.orDie)

    return Service.of({
      list: Effect.fn("CommunityPeers.list")(function* () {
        return (yield* all()).map(rowPeer)
      }),

      get: Effect.fn("CommunityPeers.get")(function* (networkID: string) {
        const row = yield* db
          .select()
          .from(CommunityPeerTable)
          .where(eq(CommunityPeerTable.network_id, networkID))
          .get()
          .pipe(Effect.orDie)
        return row === undefined ? undefined : rowPeer(row)
      }),

      learn: Effect.fn("CommunityPeers.learn")(function* (networkID, routes, source = "px", introducedBy) {
        if (InstanceIdentityStore.parseNetworkID(networkID) === undefined) return false
        if (networkID === (yield* identity.identity()).networkID) return false

        const clean = CommunityRoute.dialableAll(routes, { hearsay: CommunityRoute.isHearsay(source) })
        if (clean.length === 0) return false

        const existing = yield* db
          .select()
          .from(CommunityPeerTable)
          .where(eq(CommunityPeerTable.network_id, networkID))
          .get()
          .pipe(Effect.orDie)

        if (source !== "px")
          for (const route of clean) {
            yield* db
              .delete(CommunityPeerTable)
              .where(
                and(
                  sql`EXISTS (SELECT 1 FROM json_each(${CommunityPeerTable.routes}) WHERE value = ${route})`,
                  sql`${CommunityPeerTable.network_id} <> ${networkID}`,
                ),
              )
              .run()
              .pipe(Effect.orDie)
          }

        const merged = [...new Set([...clean, ...(existing?.routes ?? [])])].slice(0, MAX_ROUTES_PER_PEER)
        if (existing === undefined) {
          yield* db
            .insert(CommunityPeerTable)
            .values({ network_id: networkID, routes: merged, source, ...(introducedBy === undefined ? {} : { introduced_by: introducedBy }) })
            .onConflictDoNothing()
            .run()
            .pipe(Effect.orDie)
          yield* evict()
          return true
        }
        yield* db
          .update(CommunityPeerTable)
          .set({ routes: merged })
          .where(eq(CommunityPeerTable.network_id, networkID))
          .run()
          .pipe(Effect.orDie)
        return merged.length !== (existing.routes ?? []).length
      }),

      seen: Effect.fn("CommunityPeers.seen")(function* (networkID: string) {
        const updated = yield* db
          .update(CommunityPeerTable)
          .set({ last_seen_at: Date.now() })
          .where(eq(CommunityPeerTable.network_id, networkID))
          .returning({ id: CommunityPeerTable.network_id })
          .all()
          .pipe(Effect.orDie)
        return updated.length > 0
      }),

      verified: Effect.fn("CommunityPeers.verified")(function* (networkID: string, name: string) {
        const now = Date.now()
        const updated = yield* db
          .update(CommunityPeerTable)
          .set({ verified_at: now, last_seen_at: now, name: name === "" ? null : name })
          .where(eq(CommunityPeerTable.network_id, networkID))
          .returning({ id: CommunityPeerTable.network_id })
          .all()
          .pipe(Effect.orDie)
        return updated.length > 0
      }),

      sample: Effect.fn("CommunityPeers.sample")(function* (limit = PX_SAMPLE) {
        const rows = yield* all()
        const offered: Peer[] = []
        for (const row of rows) {
          if (offered.length >= limit) break
          if (row.routes === null || row.routes.length === 0) continue
          const contact = yield* contacts.get(row.network_id)
          if (contact?.blocked === true) continue
          offered.push(rowPeer(row))
        }
        return offered
      }),
    })
  }),
)

export const node = makeGlobalNode({
  service: Service,
  layer,
  deps: [Database.node, InstanceIdentityStore.node, CommunityContacts.node],
})
