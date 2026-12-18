import { index, integer, primaryKey, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core"
import { Timestamps } from "../database/schema.sql"
import type { Messenger } from "@novaclaw/schema/messenger"


export const MessengerAccountTable = sqliteTable("messenger_account", {
  id: text().$type<Messenger.AccountID>().primaryKey(),
  agent_id: text().notNull(),
  driver_id: text().notNull(),
  label: text().notNull(),
  enabled: integer({ mode: "boolean" }).notNull(),
  credential_id: text(),
  settings: text({ mode: "json" }).notNull(),
  ...Timestamps,
})

export const MessengerChatTable = sqliteTable(
  "messenger_chat",
  {
    account_id: text().$type<Messenger.AccountID>().notNull(),
    chat_id: text().notNull(),
    kind: text().$type<Messenger.ChatKind>().notNull(),
    title: text().notNull(),
    last_seen: integer().notNull(),
    proposed_access: text().$type<Messenger.SourceAccess>(),
    declared_access: text().$type<Messenger.SourceAccess>(),
    ...Timestamps,
  },
  (table) => [primaryKey({ columns: [table.account_id, table.chat_id] })],
)

export const MessengerContactTable = sqliteTable(
  "messenger_contact",
  {
    account_id: text().$type<Messenger.AccountID>().notNull(),
    sender_id: text().notNull(),
    name: text().notNull(),
    trust: text().$type<Messenger.ContactTrust>().notNull(),
    paired_at: integer(),
    ...Timestamps,
  },
  (table) => [primaryKey({ columns: [table.account_id, table.sender_id] })],
)

export const MessengerBindingTable = sqliteTable(
  "messenger_binding",
  {
    id: text().$type<Messenger.BindingID>().primaryKey(),
    account_id: text().$type<Messenger.AccountID>().notNull(),
    chat_id: text().notNull(),
    session_id: text().notNull(),
    trust: text().$type<Messenger.Trust>().notNull(),
    status: text().$type<Messenger.BindingStatus>().notNull(),
    ...Timestamps,
  },
  (table) => [
    uniqueIndex("messenger_binding_chat_idx").on(table.account_id, table.chat_id),
    index("messenger_binding_session_idx").on(table.session_id),
  ],
)

export const MessengerCursorTable = sqliteTable("messenger_cursor", {
  account_id: text().$type<Messenger.AccountID>().primaryKey(),
  cursor: text({ mode: "json" }).notNull(),
  ...Timestamps,
})

export const MessengerInboundTable = sqliteTable(
  "messenger_inbound",
  {
    account_id: text().$type<Messenger.AccountID>().notNull(),
    chat_id: text().notNull(),
    message_id: text().notNull(),
    time_routed: integer(),
    ...Timestamps,
  },
  (table) => [
    primaryKey({ columns: [table.account_id, table.chat_id, table.message_id] }),
    index("messenger_inbound_routed_idx").on(table.time_routed),
  ],
)

export const MessengerInitiationTable = sqliteTable("messenger_initiation", {
  scope: text().primaryKey(),
  day: text().notNull(),
  count: integer().notNull(),
  ...Timestamps,
})

export const MessengerMessageTable = sqliteTable(
  "messenger_message",
  {
    id: integer().primaryKey({ autoIncrement: true }),
    account_id: text().$type<Messenger.AccountID>().notNull(),
    chat_id: text().notNull(),
    message_id: text(),
    sender_id: text(),
    author: text(),
    direction: text().$type<"in" | "out">().notNull(),
    text: text().notNull(),
    at: integer().notNull(),
  },
  (table) => [
    uniqueIndex("messenger_message_delivery_idx").on(table.account_id, table.chat_id, table.message_id),
    index("messenger_message_chat_idx").on(table.account_id, table.chat_id, table.at),
    index("messenger_message_sender_idx").on(table.account_id, table.sender_id),
  ],
)
