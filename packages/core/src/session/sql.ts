import { sql } from "drizzle-orm"
import { sqliteTable, text, integer, index, primaryKey, real, uniqueIndex } from "drizzle-orm/sqlite-core"
import * as DatabasePath from "../database/path"
import type { SessionMessage } from "./message"
import type { Prompt } from "./prompt"
import type { SessionInput } from "./input"
import type { Snapshot } from "../snapshot"
import type { SessionSchema } from "./schema"
import { WorkspaceV2 } from "../workspace"
import { Timestamps } from "../database/schema.sql"
import type { SystemContext } from "../system-context/index"
import { Schema } from "effect"
import { AgentV2 } from "../agent"
import type { Revert } from "@novaclaw/schema/revert"
import { SessionProviderRecovery } from "@novaclaw/schema/session-provider-recovery"

type SessionMessageData = Omit<(typeof SessionMessage.Message)["Encoded"], "type" | "id">
export type StoredProviderRecovery = typeof SessionProviderRecovery.Info.Encoded

export const storeProviderRecovery = (recovery: SessionProviderRecovery.Info): StoredProviderRecovery =>
  Schema.encodeSync(SessionProviderRecovery.Info)(recovery)

export const loadProviderRecovery = (stored: StoredProviderRecovery): SessionProviderRecovery.Info => {
  const dispatchedAt: unknown = stored.dispatchedAt
  const legacyDispatchedAt = typeof dispatchedAt === "string" ? Date.parse(dispatchedAt) : undefined
  return Schema.decodeUnknownSync(SessionProviderRecovery.Info)(
    legacyDispatchedAt === undefined
      ? stored
      : {
          ...stored,
          dispatchedAt: Number.isFinite(legacyDispatchedAt) ? legacyDispatchedAt : undefined,
        },
  )
}

export const SessionTable = sqliteTable(
  "session",
  {
    id: text().$type<SessionSchema.ID>().primaryKey(),
    workspace_id: text().$type<WorkspaceV2.ID>(),
    parent_id: text().$type<SessionSchema.ID>(),
    slug: text().notNull(),
    directory: DatabasePath.directoryColumn().notNull(),
    path: DatabasePath.pathColumn(),
    title: text().notNull(),
    version: text().notNull(),
    share_url: text(),
    summary_additions: integer(),
    summary_deletions: integer(),
    summary_files: integer(),
    summary_diffs: text({ mode: "json" }).$type<Snapshot.LegacyFileDiff[]>(),
    summary_from: text(),
    summary_to: text(),
    summary_complete: integer({ mode: "boolean" }),
    metadata: text({ mode: "json" }).$type<Record<string, unknown>>(),
    cost: real().notNull().default(0),
    tokens_input: integer().notNull().default(0),
    tokens_output: integer().notNull().default(0),
    tokens_reasoning: integer().notNull().default(0),
    tokens_cache_read: integer().notNull().default(0),
    tokens_cache_write: integer().notNull().default(0),
    revert: text({ mode: "json" }).$type<Revert.State>(),
    agent: text(),
    model: text({ mode: "json" }).$type<{
      id: string
      providerID: string
      variant?: string
    }>(),
    device: text(),
    control_binding: text(),
    type: text().$type<"interactive" | "sub-agent" | "goal-oriented">(),
    priority: integer(),
    responder: text().$type<"nova" | "operator">(),
    permission_mode: text().$type<"plan" | "ask" | "surgical" | "bypass" | "yolo">(),
    strict: text({ mode: "json" }).$type<{
      enabled?: boolean
      verification?: boolean
      recovery?: boolean
      editingAids?: boolean
      budgetSteering?: boolean
      attempts?: number
      wallMinutes?: number
      executionTokens?: number
      reasoningTokens?: number
    }>(),
    introspection: integer({ mode: "boolean" }),
    quality: integer({ mode: "boolean" }),
    affective: integer({ mode: "boolean" }),
    thinking_budget: integer({ mode: "boolean" }),
    surgical_edits: integer({ mode: "boolean" }),
    ask_before_changes: integer({ mode: "boolean" }),
    safe_mode: integer({ mode: "boolean" }),
    context_budget: integer({ mode: "boolean" }),
    short_chat: integer({ mode: "boolean" }),
    provider_recovery: text({ mode: "json" }).$type<StoredProviderRecovery>(),
    result: text({ mode: "json" }).$type<unknown>(),
    ...Timestamps,
    time_compacting: integer(),
    time_archived: integer(),
  },
  (table) => [
    index("session_workspace_idx").on(table.workspace_id),
    index("session_parent_idx").on(table.parent_id),
    uniqueIndex("session_agent_live_root_idx")
      .on(table.agent)
      .where(sql`${table.parent_id} IS NULL AND ${table.time_archived} IS NULL AND ${table.agent} IS NOT NULL`),
  ],
)

export const encodeServingIdentities = (identities: ReadonlyArray<string>): string => JSON.stringify(identities)

export const decodeServingIdentities = (raw: string | null | undefined): ReadonlyArray<string> => {
  if (raw === null || raw === undefined || raw.length === 0) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === "string") : []
  } catch {
    return []
  }
}

export const SessionExecutionTable = sqliteTable(
  "session_execution",
  {
    session_id: text()
      .$type<SessionSchema.ID>()
      .primaryKey()
      .references(() => SessionTable.id, { onDelete: "cascade" }),
    attempt_id: text().notNull().unique(),
    generation: integer().notNull(),
    owner_id: text().notNull(),
    state: text()
      .$type<"starting" | "busy" | "recovering" | "paused" | "failed" | "interrupted" | "settled">()
      .notNull(),
    phase: text().$type<"drain" | "waiting" | "provider" | "tool" | "maintenance">().notNull(),
    failure_class: text(),
    failure_detail: text(),
    served_by: text(),
    failure_count: integer().notNull().default(0),
    heartbeat_at: integer().notNull(),
    checkpoint_at: integer(),
    tool_call_id: text(),
    tool_name: text(),
    tool_side_effect: text().$type<"read" | "idempotent-write" | "non-idempotent" | "external-unknown">(),
    tool_state: text().$type<"dispatched" | "settled">(),
    provider_recovery: text({ mode: "json" }).$type<StoredProviderRecovery>(),
    started_at: integer().notNull(),
    time_updated: integer().notNull(),
  },
  (table) => [index("session_execution_state_heartbeat_idx").on(table.state, table.heartbeat_at)],
)

export const SessionAutoGrantTable = sqliteTable("session_auto_grant", {
  session_id: text()
    .$type<SessionSchema.ID>()
    .primaryKey()
    .references(() => SessionTable.id, { onDelete: "cascade" }),
  mode: text().$type<"plan" | "ask" | "surgical" | "bypass" | "yolo">().notNull(),
  justification: text().notNull(),
  at: integer().notNull(),
})

export const SessionComponentTable = sqliteTable(
  "session_component",
  {
    session_id: text()
      .$type<SessionSchema.ID>()
      .notNull()
      .references(() => SessionTable.id, { onDelete: "cascade" }),
    kind: text().notNull(),
    component_id: text().notNull(),
    schema_version: integer().notNull(),
    lifetime: text().$type<"entity" | "attempt" | "bounded">().notNull(),
    attempt_id: text(),
    generation: integer(),
    expires_at: integer(),
    value: text({ mode: "json" }).$type<Schema.Json>().notNull(),
    ...Timestamps,
  },
  (table) => [
    primaryKey({ columns: [table.session_id, table.kind, table.component_id] }),
    index("session_component_kind_idx").on(table.kind),
    index("session_component_expiry_idx").on(table.expires_at),
  ],
)

export const TodoTable = sqliteTable(
  "todo",
  {
    session_id: text()
      .$type<SessionSchema.ID>()
      .notNull()
      .references(() => SessionTable.id, { onDelete: "cascade" }),
    content: text().notNull(),
    status: text().notNull(),
    priority: text().notNull(),
    position: integer().notNull(),
    ...Timestamps,
  },
  (table) => [
    primaryKey({ columns: [table.session_id, table.position] }),
    index("todo_session_idx").on(table.session_id),
  ],
)

export const TodoSnapshotTable = sqliteTable(
  "todo_snapshot",
  {
    attempt_id: text().notNull(),
    content: text().notNull(),
    status: text().notNull(),
    priority: text().notNull(),
    position: integer().notNull(),
    ...Timestamps,
  },
  (table) => [
    primaryKey({ columns: [table.attempt_id, table.position] }),
    index("todo_snapshot_attempt_idx").on(table.attempt_id),
  ],
)


export const SessionTagTable = sqliteTable(
  "session_tag",
  {
    session_id: text()
      .$type<SessionSchema.ID>()
      .notNull()
      .references(() => SessionTable.id, { onDelete: "cascade" }),
    tag: text().notNull(),
    ...Timestamps,
  },
  (table) => [primaryKey({ columns: [table.session_id, table.tag] }), index("session_tag_tag_idx").on(table.tag)],
)

export const SessionMessageTable = sqliteTable(
  "session_message",
  {
    id: text().$type<SessionMessage.ID>().primaryKey(),
    session_id: text()
      .$type<SessionSchema.ID>()
      .notNull()
      .references(() => SessionTable.id, { onDelete: "cascade" }),
    type: text().$type<SessionMessage.Type>().notNull(),
    seq: integer().notNull(),
    ...Timestamps,
    data: text({ mode: "json" }).notNull().$type<SessionMessageData>(),
  },
  (table) => [
    uniqueIndex("session_message_session_seq_idx").on(table.session_id, table.seq),
    index("session_message_session_type_seq_idx").on(table.session_id, table.type, table.seq),
    index("session_message_prefix_fingerprint_idx").on(table.session_id, table.seq, table.type, table.time_updated),
    index("session_message_session_time_created_id_idx").on(table.session_id, table.time_created, table.id),
    index("session_message_time_created_idx").on(table.time_created),
  ],
)

export const SessionCompactionTable = sqliteTable(
  "session_compaction",
  {
    id: text().$type<SessionMessage.ID>().primaryKey(),
    session_id: text()
      .$type<SessionSchema.ID>()
      .notNull()
      .references(() => SessionTable.id, { onDelete: "cascade" }),
    seq: integer().notNull(),
    prefix_seq: integer().notNull(),
    prefix_hash: text().notNull(),
    reason: text().$type<"auto" | "manual">().notNull(),
    summary: text().notNull(),
    recent: text().notNull(),
    metadata: text({ mode: "json" }).$type<Record<string, unknown>>(),
    time_created: integer().notNull(),
  },
  (table) => [
    uniqueIndex("session_compaction_session_seq_idx").on(table.session_id, table.seq),
    index("session_compaction_session_prefix_idx").on(table.session_id, table.prefix_seq),
  ],
)

export const SessionInputTable = sqliteTable(
  "session_input",
  {
    id: text().$type<SessionMessage.ID>().primaryKey(),
    session_id: text()
      .$type<SessionSchema.ID>()
      .notNull()
      .references(() => SessionTable.id, { onDelete: "cascade" }),
    prompt: text({ mode: "json" }).notNull().$type<Prompt>(),
    delivery: text().$type<SessionInput.Delivery>().notNull(),
    admitted_seq: integer().notNull(),
    promoted_seq: integer(),
    time_created: integer()
      .notNull()
      .$default(() => Date.now()),
  },
  (table) => [
    index("session_input_session_pending_delivery_seq_idx").on(
      table.session_id,
      table.promoted_seq,
      table.delivery,
      table.admitted_seq,
    ),
    uniqueIndex("session_input_session_admitted_seq_idx").on(table.session_id, table.admitted_seq),
    uniqueIndex("session_input_session_promoted_seq_idx").on(table.session_id, table.promoted_seq),
  ],
)

export const SessionContextEpochTable = sqliteTable("session_context_epoch", {
  session_id: text()
    .$type<SessionSchema.ID>()
    .primaryKey()
    .references(() => SessionTable.id, { onDelete: "cascade" }),
  baseline: text().notNull(),
  snapshot: text({ mode: "json" }).notNull().$type<SystemContext.Snapshot>(),
  baseline_seq: integer().notNull(),
})
