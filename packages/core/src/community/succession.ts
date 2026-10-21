export * as CommunitySuccession from "./succession"

import { sql } from "drizzle-orm"
import { Context, Effect, Layer } from "effect"
import { CommunityObservationTable, CommunitySuccessionTable } from "./sql"
import { Database } from "../database/database"
import { makeGlobalNode } from "../effect/app-node"
import { InstanceIdentityStore } from "../instance-identity-store"


export interface Statement {
  readonly predecessor: string
  readonly successor: string
  readonly at: number
  readonly signature: string
  readonly successorSignature: string
}

export const canonicalBytes = InstanceIdentityStore.successionBytes

export const verify = (statement: Statement): boolean => {
  if (typeof statement.predecessor !== "string" || typeof statement.successor !== "string") return false
  if (typeof statement.signature !== "string" || typeof statement.successorSignature !== "string") return false
  if (!Number.isSafeInteger(statement.at) || statement.at < 0) return false
  if (statement.predecessor === statement.successor) return false
  if (InstanceIdentityStore.parseNetworkID(statement.successor) === undefined) return false
  const signature = Buffer.from(statement.signature, "base64url")
  const successorSignature = Buffer.from(statement.successorSignature, "base64url")
  if (signature.length !== 64 || successorSignature.length !== 64) return false
  const bytes = canonicalBytes(statement)
  if (!InstanceIdentityStore.verifySignature(statement.predecessor, bytes, signature)) return false
  return InstanceIdentityStore.verifySignature(statement.successor, bytes, successorSignature)
}

export const resolve = (from: string, statements: readonly Statement[]): string => {
  let current = from
  const seen = new Set<string>([from])
  for (;;) {
    const next = statements.find((statement) => statement.predecessor === current && verify(statement))
    if (next === undefined || seen.has(next.successor)) return current
    seen.add(next.successor)
    current = next.successor
  }
}

export const MAX_STATEMENTS = 1_000

export interface StoreInterface {
  readonly remember: (statement: Statement) => Effect.Effect<boolean>
  readonly known: () => Effect.Effect<ReadonlyArray<Statement>>
}

export class Store extends Context.Service<Store, StoreInterface>()("@novaclaw/v2/CommunitySuccessionStore") {}

export const layer = Layer.effect(
  Store,
  Effect.gen(function* () {
    const { db } = yield* Database.Service

    return Store.of({
      remember: Effect.fn("CommunitySuccession.remember")(function* (statement: Statement) {
        if (!verify(statement)) return false
        const inserted = yield* db
          .insert(CommunitySuccessionTable)
          .values({
            network_id: statement.predecessor,
            successor_id: statement.successor,
            claimed_at: statement.at,
            signature: statement.signature,
            successor_signature: statement.successorSignature,
          })
          // A key rotates once: the first proven chain wins, and a later fork changes nothing.
          .onConflictDoNothing()
          .returning({ id: CommunitySuccessionTable.network_id })
          .all()
          .pipe(Effect.orDie)
        if (inserted.length === 0) return false

        yield* db
          .delete(CommunitySuccessionTable)
          .where(
            sql`${CommunitySuccessionTable.network_id} NOT IN (
              SELECT network_id FROM ${CommunitySuccessionTable}
              ORDER BY time_created DESC, rowid DESC
              LIMIT ${MAX_STATEMENTS}
            )
            AND ${CommunitySuccessionTable.network_id} NOT IN (SELECT subject FROM ${CommunityObservationTable})
            AND ${CommunitySuccessionTable.successor_id} NOT IN (SELECT subject FROM ${CommunityObservationTable})`,
          )
          .run()
          .pipe(Effect.orDie)
        return true
      }),

      known: Effect.fn("CommunitySuccession.known")(function* () {
        const rows = yield* db.select().from(CommunitySuccessionTable).all().pipe(Effect.orDie)
        return rows.map((row) => ({
          predecessor: row.network_id,
          successor: row.successor_id,
          at: row.claimed_at,
          signature: row.signature,
          successorSignature: row.successor_signature,
        }))
      }),
    })
  }),
)

export const node = makeGlobalNode({ service: Store, layer, deps: [Database.node] })
