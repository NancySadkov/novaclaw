export * as CommunityContacts from "./contacts"

import { eq, inArray, or } from "drizzle-orm"
import { Context, Effect, Layer, Schema } from "effect"
import { Database } from "../database/database"
import { makeGlobalNode } from "../effect/app-node"
import { CommunitySuccession } from "./succession"
import { InstanceIdentityStore } from "../instance-identity-store"
import { CommunityContactTable, CommunityObservationTable, CommunitySuccessionTable } from "./sql"


export interface Contact {
  readonly networkID: string
  readonly petname?: string
  readonly trust?: number
  readonly formerIDs?: readonly string[]
  readonly routes: readonly string[]
  readonly lastSeenAt?: number
  readonly blocked: boolean
  readonly addedAt: number
}

export class ContactError extends Schema.TaggedErrorClass<ContactError>()("CommunityContacts.ContactError", {
  message: Schema.String,
}) {}

export interface Interface {
  readonly list: () => Effect.Effect<ReadonlyArray<Contact>>
  readonly get: (networkID: string) => Effect.Effect<Contact | undefined>
  readonly add: (input: {
    readonly networkID: string
    readonly petname?: string
    readonly routes?: readonly string[]
    readonly trust?: number
  }) => Effect.Effect<Contact, ContactError>
  readonly forget: (networkID: string) => Effect.Effect<boolean>
  readonly setBlocked: (networkID: string, blocked: boolean) => Effect.Effect<boolean>
  readonly observe: (networkID: string, routes: readonly string[]) => Effect.Effect<boolean>
  readonly follow: (statement: CommunitySuccession.Statement) => Effect.Effect<boolean>
  readonly followAll: (statements: readonly CommunitySuccession.Statement[]) => Effect.Effect<number>
  readonly bootstrap: () => Effect.Effect<ReadonlyArray<Contact>>
}

export class Service extends Context.Service<Service, Interface>()("@novaclaw/v2/CommunityContacts") {}

const rowContact = (row: typeof CommunityContactTable.$inferSelect): Contact => ({
  ...(row.trust === null ? {} : { trust: row.trust }),
  networkID: row.network_id,
  ...(row.petname === null ? {} : { petname: row.petname }),
  routes: row.routes ?? [],
  ...(row.last_seen_at === null ? {} : { lastSeenAt: row.last_seen_at }),
  blocked: row.blocked,
  addedAt: row.time_created,
})

const formerIDs = (rows: readonly (typeof CommunityContactTable.$inferSelect)[], current: string): string[] => {
  const backwards = new Map<string, string>()
  for (const entry of rows) if (entry.successor_id != null) backwards.set(entry.successor_id, entry.network_id)
  const chain: string[] = []
  const seen = new Set([current])
  for (let key = backwards.get(current); key !== undefined && !seen.has(key); key = backwards.get(key)) {
    seen.add(key)
    chain.push(key)
  }
  return chain
}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const { db } = yield* Database.Service

    const row = (networkID: string) =>
      db
        .select()
        .from(CommunityContactTable)
        .where(eq(CommunityContactTable.network_id, networkID))
        .get()
        .pipe(Effect.orDie)

    const resolveRow = Effect.fn("CommunityContacts.resolveRow")(function* (networkID: string) {
      let current = yield* row(networkID)
      const visited = new Set([networkID])
      while (current?.successor_id != null && !visited.has(current.successor_id)) {
        visited.add(current.successor_id)
        const next = yield* row(current.successor_id)
        if (next === undefined) break
        current = next
      }
      return current
    })

    const get = Effect.fn("CommunityContacts.get")(function* (networkID: string) {
      const resolved = yield* resolveRow(networkID)
      return resolved === undefined ? undefined : rowContact(resolved)
    })

    const currentID = Effect.fn("CommunityContacts.currentID")(function* (networkID: string) {
      return (yield* resolveRow(networkID))?.network_id ?? networkID
    })

    const follow = Effect.fn("CommunityContacts.follow")(function* (statement: CommunitySuccession.Statement) {
        if (!CommunitySuccession.verify(statement)) return false
        const existing = yield* row(statement.predecessor)
        if (existing === undefined) return false
        if (existing.successor_id != null) return false

        if ((yield* get(statement.successor)) !== undefined) return false

        yield* db
          .insert(CommunityContactTable)
          .values({
            network_id: statement.successor,
            ...(existing.petname === null ? {} : { petname: existing.petname }),
            routes: [...existing.routes],
            blocked: existing.blocked,
            ...(existing.last_seen_at === null ? {} : { last_seen_at: existing.last_seen_at }),
          })
          .run()
          .pipe(Effect.orDie)
        yield* db
          .update(CommunityContactTable)
          .set({ successor_id: statement.successor })
          .where(eq(CommunityContactTable.network_id, statement.predecessor))
          .run()
          .pipe(Effect.orDie)
        return true
    })

    return Service.of({
      get,
      list: Effect.fn("CommunityContacts.list")(function* () {
        const rows = yield* db.select().from(CommunityContactTable).all().pipe(Effect.orDie)
        return rows
          .filter((entry) => entry.successor_id == null)
          .map((entry) => ({ ...rowContact(entry), formerIDs: formerIDs(rows, entry.network_id) }))
      }),

      add: Effect.fn("CommunityContacts.add")(function* (input) {
        if (InstanceIdentityStore.parseNetworkID(input.networkID) === undefined)
          return yield* new ContactError({
            message: `Not a network identity: ${input.networkID.slice(0, 24)}… (expected nid_ followed by a 32-byte key)`,
          })

        const updates = {
          ...(input.petname === undefined ? {} : { petname: input.petname }),
          ...(input.trust === undefined ? {} : { trust: Math.min(5, Math.max(1, Math.trunc(input.trust))) }),
          ...(input.routes === undefined ? {} : { routes: [...input.routes] }),
        }
        const networkID = yield* currentID(input.networkID)
        const insert = db.insert(CommunityContactTable).values({
          network_id: networkID,
          ...updates,
          routes: [...(input.routes ?? [])],
        })

        yield* (Object.keys(updates).length === 0
          ? insert.onConflictDoNothing()
          : insert.onConflictDoUpdate({ target: CommunityContactTable.network_id, set: updates })
        )
          .run()
          .pipe(Effect.orDie)

        const stored = yield* get(networkID)
        return stored ?? { networkID, routes: [], blocked: false, addedAt: Date.now() }
      }),

      forget: Effect.fn("CommunityContacts.forget")(function* (networkID: string) {
        const rows = yield* db.select().from(CommunityContactTable).all().pipe(Effect.orDie)
        const statements = yield* db.select().from(CommunitySuccessionTable).all().pipe(Effect.orDie)
        const target = (yield* resolveRow(networkID))?.network_id ?? networkID
        const chain = new Set<string>([target, ...formerIDs(rows, target)])
        for (let added = true; added; ) {
          added = false
          for (const link of statements) {
            if (chain.has(link.network_id) && !chain.has(link.successor_id)) {
              chain.add(link.successor_id)
              added = true
            }
            if (chain.has(link.successor_id) && !chain.has(link.network_id)) {
              chain.add(link.network_id)
              added = true
            }
          }
        }
        const removed = yield* db
          .delete(CommunityContactTable)
          .where(inArray(CommunityContactTable.network_id, [...chain]))
          .returning({ id: CommunityContactTable.network_id })
          .all()
          .pipe(Effect.orDie)

        const forgottenNotes = yield* db
          .delete(CommunityObservationTable)
          .where(inArray(CommunityObservationTable.subject, [...chain]))
          .returning({ subject: CommunityObservationTable.subject })
          .all()
          .pipe(Effect.orDie)

        const forgottenLinks = yield* db
          .delete(CommunitySuccessionTable)
          .where(
            or(
              inArray(CommunitySuccessionTable.network_id, [...chain]),
              inArray(CommunitySuccessionTable.successor_id, [...chain]),
            ),
          )
          .returning({ id: CommunitySuccessionTable.network_id })
          .all()
          .pipe(Effect.orDie)

        return removed.length > 0 || forgottenNotes.length > 0 || forgottenLinks.length > 0
      }),

      setBlocked: Effect.fn("CommunityContacts.setBlocked")(function* (networkID: string, blocked: boolean) {
        const updated = yield* db
          .update(CommunityContactTable)
          .set({ blocked })
          .where(eq(CommunityContactTable.network_id, yield* currentID(networkID)))
          .returning({ id: CommunityContactTable.network_id })
          .all()
          .pipe(Effect.orDie)
        if (updated.length > 0) return true

        if (!blocked) return false
        if (InstanceIdentityStore.parseNetworkID(networkID) === undefined) return false
        yield* db
          .insert(CommunityContactTable)
          .values({ network_id: networkID, blocked: true, routes: [] })
          .onConflictDoNothing()
          .run()
          .pipe(Effect.orDie)
        return true
      }),

      observe: Effect.fn("CommunityContacts.observe")(function* (networkID: string, routes: readonly string[]) {
        const updated = yield* db
          .update(CommunityContactTable)
          .set({ routes: [...routes], last_seen_at: Date.now() })
          // Reaching a peer at an old key still tells us where that PERSON is, so the route lands on
          // their current row rather than on a key nothing will dial again.
          .where(eq(CommunityContactTable.network_id, yield* currentID(networkID)))
          .returning({ id: CommunityContactTable.network_id })
          .all()
          .pipe(Effect.orDie)
        return updated.length > 0
      }),

      follow,
      followAll: Effect.fn("CommunityContacts.followAll")(function* (
        statements: readonly CommunitySuccession.Statement[],
      ) {
        const rows = (yield* db.select().from(CommunityContactTable).all().pipe(Effect.orDie))
          // Only rows at a peer's CURRENT key: a superseded row is that same person one link back,
          // and walking it again would re-follow a chain already proved.
          .filter((entry) => entry.successor_id == null)
        let moved = 0
        for (const row of rows) {
          const destination = CommunitySuccession.resolve(row.network_id, statements)
          if (destination === row.network_id) continue
          let current = row.network_id
          let stepped = false
          while (current !== destination) {
            const link = statements.find(
              (candidate) => candidate.predecessor === current && CommunitySuccession.verify(candidate),
            )
            if (link === undefined) break
            if (!(yield* follow(link))) break
            current = link.successor
            stepped = true
          }
          if (stepped) moved++
        }
        return moved
      }),

      bootstrap: Effect.fn("CommunityContacts.bootstrap")(function* () {
        const rows = yield* db.select().from(CommunityContactTable).all().pipe(Effect.orDie)
        return rows
          // ⚠️ A superseded row is a key its holder ROTATED AWAY FROM. Its routes may still look
          // perfectly good, and dialling them bootstraps through an identity nobody answers as.
          .filter((entry) => entry.successor_id == null)
          .map(rowContact)
          // A blocked peer is not an entry point: bootstrapping through someone whose messages you
          // refuse would reconnect you to them on every start.
          .filter((contact) => !contact.blocked && contact.routes.length > 0)
      }),
    })
  }),
)

export const defaultLayer = layer.pipe(Layer.provide(Database.defaultLayer))

export const node = makeGlobalNode({ service: Service, layer, deps: [Database.node] })
