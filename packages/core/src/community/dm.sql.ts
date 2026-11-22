import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core"
import { Timestamps } from "../database/schema.sql"

export const CommunityDirectMessageTable = sqliteTable(
  "community_direct_message",
  {
    id: text().primaryKey(),
    peer: text().notNull(),
    direction: text().notNull(),
    kind: text().notNull().default("operator"),
    body: text().notNull(),
    claimed_at: integer().notNull(),
    received_at: integer().notNull(),
    signature: text().notNull(),
    ...Timestamps,
  },
  (table) => [index("community_direct_message_peer_idx").on(table.peer, table.received_at)],
)
