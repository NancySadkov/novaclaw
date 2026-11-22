import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core"
import { Timestamps } from "../database/schema.sql"

export const CommunityContactTable = sqliteTable("community_contact", {
  network_id: text().primaryKey(),
  successor_id: text(),
  petname: text(),
  routes: text({ mode: "json" }).$type<string[]>().notNull().$default(() => []),
  last_seen_at: integer(),
  blocked: integer({ mode: "boolean" }).notNull().$default(() => false),
  trust: integer(),
  ...Timestamps,
})

export const CommunityPeerTable = sqliteTable("community_peer", {
  network_id: text().primaryKey(),
  routes: text({ mode: "json" }).$type<string[]>().notNull().$default(() => []),
  last_seen_at: integer(),
  source: text().notNull().default("px"),
  introduced_by: text(),
  verified_at: integer(),
  name: text(),
  ...Timestamps,
})

export const CommunitySuccessionTable = sqliteTable("community_succession", {
  network_id: text().primaryKey(),
  successor_id: text().notNull(),
  claimed_at: integer().notNull(),
  signature: text().notNull(),
  successor_signature: text().notNull(),
  ...Timestamps,
})

export const CommunityOfferTable = sqliteTable("community_offer", {
  id: text().primaryKey(),
  document: text().notNull(),
  ...Timestamps,
})


export const CommunityAnsweredTable = sqliteTable(
  "community_answered",
  {
    id: text().primaryKey(),
    asker: text().notNull(),
    at: integer().notNull(),
    ...Timestamps,
  },
  (table) => [index("community_answered_at_idx").on(table.at)],
)

export const CommunityObservationTable = sqliteTable(
  "community_observation",
  {
    id: text().primaryKey(),
    subject: text().notNull(),
    observed_at: integer().notNull(),
    context: text().notNull(),
    outcome: text().notNull(),
    note: text(),
    about: text(),
    ...Timestamps,
  },
  (table) => [index("community_observation_subject_idx").on(table.subject, table.observed_at)],
)

export const CommunityAnnouncementTable = sqliteTable(
  "community_announcement",
  {
    id: text().primaryKey(),
    key: text().notNull(),
    claimed_at: integer().notNull(),
    title: text().notNull(),
    body: text().notNull(),
    signature: text().notNull(),
    received_at: integer().notNull(),
  },
  (table) => [index("community_announcement_at_idx").on(table.claimed_at)],
)
