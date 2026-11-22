export * as SessionTree from "./tree"

import { eq } from "drizzle-orm"
import { Effect } from "effect"
import type { Database } from "../database/database"
import type { SessionSchema } from "./schema"
import { SessionTable } from "./sql"

export const ids = (
  db: Database.Interface["db"],
  first: SessionSchema.ID,
): Effect.Effect<SessionSchema.ID[]> =>
  Effect.gen(function* () {
    const found: SessionSchema.ID[] = [first]
    const seen = new Set<string>([String(first)])
    for (let index = 0; index < found.length; index++) {
      const children = yield* db
        .select({ id: SessionTable.id })
        .from(SessionTable)
        .where(eq(SessionTable.parent_id, found[index]!))
        .all()
        .pipe(Effect.orDie)
      for (const child of children) {
        if (seen.has(child.id)) continue
        seen.add(child.id)
        found.push(child.id)
      }
    }
    return found
  })
