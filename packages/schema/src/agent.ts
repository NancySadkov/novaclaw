export * as Agent from "./agent"

import { Schema } from "effect"
import { optional } from "./schema"
import { Model } from "./model"
import { Permission } from "./permission"
import { Quality } from "./quality"
import { NonNegativeInt, PositiveInt, statics } from "./schema"
import { HorizonDays } from "./scratch-horizon"

export const ID = Schema.String.pipe(Schema.brand("AgentV2.ID"))
export type ID = typeof ID.Type

export const Color = Schema.Union([
  Schema.String.check(Schema.isPattern(/^#[0-9a-fA-F]{6}$/)),
  Schema.Literals(["primary", "secondary", "accent", "success", "warning", "error", "info"]),
]).annotate({ identifier: "Agent.Color" })
export type Color = typeof Color.Type

export interface Info extends Schema.Schema.Type<typeof Info> {}
export const Info = Schema.Struct({
  id: ID,
  model: Model.Ref.pipe(optional),
  system: Schema.String.pipe(optional),
  name: Schema.String.pipe(optional),
  title: Schema.String.pipe(optional),

  superior: ID.pipe(optional),
  avatar: Schema.String.pipe(optional),
  horizonDays: HorizonDays.pipe(optional),
  toolLabels: Schema.Boolean.pipe(optional),
  needsTaxonomy: Model.Requirement.pipe(optional),
  description: Schema.String.pipe(optional),
  directory: Schema.String.pipe(optional),
  workspace: Schema.String.pipe(optional),
  currentTask: Schema.Struct({
    title: Schema.String,
    task: Schema.String,
  }).pipe(optional),
  permissionMode: Schema.Literals(["plan", "ask", "bypass", "yolo"]).pipe(optional),
  strict: Schema.Struct({
    enabled: Schema.Boolean.pipe(optional),
    verification: Schema.Boolean.pipe(optional),
    recovery: Schema.Boolean.pipe(optional),
    editingAids: Schema.Boolean.pipe(optional),
    budgetSteering: Schema.Boolean.pipe(optional),
    attempts: Schema.Finite.pipe(optional),
    wallMinutes: Schema.Finite.pipe(optional),
    executionTokens: Schema.Finite.pipe(optional),
    reasoningTokens: Schema.Finite.pipe(optional),
  }).pipe(optional),
  shortChat: Schema.Boolean.pipe(optional),
  kind: Schema.Literals(["agent", "chat", "human"]).pipe(optional),
  service: Schema.Boolean.pipe(optional),
  operationMode: Schema.Literals(["interactive", "unattended"]).pipe(optional),
  goal: Schema.String.pipe(optional),
  teamCoordination: Schema.Boolean.pipe(optional),
  contextBudget: Schema.Boolean.pipe(optional),
  surgicalEdits: Schema.Boolean.pipe(optional),
  quality: Schema.Boolean.pipe(optional),
  qualityConfig: Quality.Config.pipe(optional),
  context: Schema.Struct({
    enabled: Schema.Boolean.pipe(optional),
    profiles: Schema.Record(Schema.String, Schema.Record(Schema.String, Schema.Int)).pipe(optional),
  }).pipe(optional),
  compaction: Schema.Struct({
    auto: Schema.Boolean.pipe(optional),
    prune: Schema.Boolean.pipe(optional),
    summarize: Schema.Boolean.pipe(optional),
    keep: Schema.Struct({ tokens: NonNegativeInt.pipe(optional) }).pipe(optional),
    buffer: NonNegativeInt.pipe(optional),
    threshold: Schema.Int.pipe(optional),
  }).pipe(optional),
  affective: Schema.Union([
    Schema.Boolean,
    Schema.Struct({
      enabled: Schema.Boolean.pipe(optional),
      temperature: Schema.Finite.pipe(optional),
      extended: Schema.Boolean.pipe(optional),
    }),
  ]).pipe(optional),
  tools: Schema.Record(Schema.String, Schema.Boolean).pipe(optional),
  reasoningBudget: NonNegativeInt.pipe(optional),
  maxToolTimeoutMs: PositiveInt.pipe(optional),
  schedulerSliceMinutes: PositiveInt.pipe(optional),
  noSubstitute: Schema.Boolean.pipe(optional),
  runtimeHeartbeatMinutes: PositiveInt.pipe(optional),
  mode: Schema.Literals(["subagent", "primary", "all"]),
  hidden: Schema.Boolean,
  paused: Schema.Boolean.pipe(optional),
  color: Color.pipe(optional),
  steps: PositiveInt.pipe(optional),
  permissions: Permission.Ruleset,
})
  .annotate({ identifier: "AgentV2.Info" })
  .pipe(
    statics((schema) => ({
      empty: (id: ID) => schema.make({ id, mode: "all", hidden: false, permissions: [] }),
    })),
  )

export interface UsageMinute extends Schema.Schema.Type<typeof UsageMinute> {}
export const UsageMinute = Schema.Struct({
  minute: Schema.Int,
  generated: Schema.Int,
}).annotate({ identifier: "Agent.UsageMinute" })

export interface TeamChatMessage extends Schema.Schema.Type<typeof TeamChatMessage> {}
export const TeamChatMessage = Schema.Struct({
  id: Schema.String,
  sender: ID,
  recipient: ID,
  turn: Schema.Literals(["ask", "answer", "announce"]),
  text: Schema.String,
  created: Schema.Finite,
}).annotate({ identifier: "Agent.TeamChatMessage" })

export interface TeamChatPage extends Schema.Schema.Type<typeof TeamChatPage> {}
export const TeamChatPage = Schema.Struct({
  data: Schema.Array(TeamChatMessage),
  cursor: Schema.Struct({
    older: Schema.optional(Schema.String),
    latest: Schema.optional(Schema.String),
  }),
}).annotate({ identifier: "Agent.TeamChatPage" })

export interface CoordinationEntry extends Schema.Schema.Type<typeof CoordinationEntry> {}
export const CoordinationEntry = Schema.Struct({
  agent: ID,
  name: Schema.String.pipe(optional),
  title: Schema.String.pipe(optional),
  superior: ID.pipe(optional),
  taskTitle: Schema.String.pipe(optional),
  task: Schema.String.pipe(optional),
  teamCoordination: Schema.Boolean,
}).annotate({ identifier: "Agent.CoordinationEntry" })

export interface Chat extends Schema.Schema.Type<typeof Chat> {}
export const Chat = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  directory: Schema.String,
}).annotate({ identifier: "Agent.Chat" })

export interface ChatSummary extends Schema.Schema.Type<typeof ChatSummary> {}
export const ChatSummary = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  directory: Schema.String,
  archived: Schema.NullOr(Schema.Number),
}).annotate({ identifier: "Agent.ChatSummary" })
