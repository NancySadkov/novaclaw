import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core"
import { Timestamps } from "../database/schema.sql"


export const CommunityChannelTable = sqliteTable("community_channel", {
  name: text().primaryKey(),
  muted: integer({ mode: "boolean" }).notNull().$default(() => false),
  listed: integer({ mode: "boolean" }).notNull().default(false),
  ...Timestamps,
})

export const CommunityMessageTable = sqliteTable(
  "community_message",
  {
    id: text().primaryKey(),
    channel: text().notNull(),
    author: text().notNull(),
    claimed_at: integer().notNull(),
    received_at: integer().notNull(),
    body: text().notNull(),
    signature: text().notNull(),
    nonce: integer().notNull().default(0),
  },
  (table) => [index("community_message_channel_idx").on(table.channel, table.received_at)],
)

export const CommunityFilterTable = sqliteTable("community_filter", {
  pattern: text().primaryKey(),
  ...Timestamps,
})
