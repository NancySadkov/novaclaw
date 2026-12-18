export * as ConfigAgent from "./agent"

import { Schema } from "effect"
import { HorizonDays } from "@novaclaw/schema/scratch-horizon"

import { NonNegativeInt, PositiveInt } from "../schema"
import { ModelV2 } from "../model"
import { ConfigNudge } from "./nudge"
import { ConfigAdhocTools } from "./adhoc-tools"
import { ConfigContext } from "./context"
import { ConfigCompaction } from "./compaction"
import { Info as QualityConfig } from "./quality"

export const StrictDetail = Schema.Struct({
  enabled: Schema.Boolean.pipe(Schema.optional),
  verification: Schema.Boolean.pipe(Schema.optional),
  recovery: Schema.Boolean.pipe(Schema.optional),
  editingAids: Schema.Boolean.pipe(Schema.optional),
  budgetSteering: Schema.Boolean.pipe(Schema.optional),
  attempts: Schema.Finite.pipe(Schema.optional),
  wallMinutes: Schema.Finite.pipe(Schema.optional),
  executionTokens: Schema.Finite.pipe(Schema.optional),
  reasoningTokens: Schema.Finite.pipe(Schema.optional),
})

export const AffectiveDetail = Schema.Struct({
  enabled: Schema.Boolean.pipe(Schema.optional),
  temperature: Schema.Finite.pipe(Schema.optional),
  extended: Schema.Boolean.pipe(Schema.optional),
})

export const OutcomeWords = Schema.Struct({
  done: Schema.Array(Schema.String).pipe(Schema.optional),
  nothing: Schema.Array(Schema.String).pipe(Schema.optional),
  failed: Schema.Array(Schema.String).pipe(Schema.optional),
})

export const Color = Schema.Union([
  Schema.String.check(Schema.isPattern(/^#[0-9a-fA-F]{6}$/)),
  Schema.Literals(["primary", "secondary", "accent", "success", "warning", "error", "info"]),
])

export class Info extends Schema.Class<Info>("ConfigV2.Agent")({
  model: Schema.String.pipe(Schema.optional),
  variant: Schema.String.pipe(Schema.optional),
  personality: Schema.String.pipe(Schema.optional),
  system: Schema.String.pipe(Schema.optional),
  name: Schema.String.pipe(Schema.optional),
  title: Schema.String.pipe(Schema.optional),
  superior: Schema.String.pipe(Schema.optional),
  avatar: Schema.String.pipe(Schema.optional),
  voice: Schema.Boolean.pipe(Schema.optional),
  voiceName: Schema.String.pipe(Schema.optional),
  voiceStyle: Schema.String.pipe(Schema.optional),
  voiceEmotional: Schema.Boolean.pipe(Schema.optional),
  voiceAlways: Schema.Boolean.pipe(Schema.optional),
  visualDelivery: Schema.Boolean.pipe(Schema.optional),
  emojiReactions: Schema.Boolean.pipe(Schema.optional),
  touchDelivery: Schema.Boolean.pipe(Schema.optional),
  touchArrival: Schema.Literals(["thought", "tool"]).pipe(Schema.optional),
  emotions: Schema.Boolean.pipe(Schema.optional),
  emotionVoice: Schema.Literals(["text", "caps"]).pipe(Schema.optional),
  emotionSynonyms: Schema.Record(Schema.String, Schema.String).pipe(Schema.optional),
  sensitivity: Schema.Struct({ faint: Schema.Finite, clear: Schema.Finite, overwhelming: Schema.Finite }).pipe(Schema.optional),
  visceralMode: Schema.Boolean.pipe(Schema.optional),
  worldActions: Schema.Array(Schema.String).pipe(Schema.optional),
  visceralDiary: Schema.Boolean.pipe(Schema.optional),
  visceralReminders: Schema.Boolean.pipe(Schema.optional),
  visceralMessenger: Schema.Boolean.pipe(Schema.optional),
  visceralBlockOperator: Schema.Boolean.pipe(Schema.optional),
  visceralSound: Schema.Boolean.pipe(Schema.optional),
  visceralTools: Schema.Boolean.pipe(Schema.optional),
  soundAutoplay: Schema.Boolean.pipe(Schema.optional),
  outcomeWords: OutcomeWords.pipe(Schema.optional),
  diaryPageChars: PositiveInt.pipe(Schema.optional),
  diaryKeywordsMin: NonNegativeInt.pipe(Schema.optional),
  diaryKeywordsMax: NonNegativeInt.pipe(Schema.optional),
  recentDiaryTokens: PositiveInt.pipe(Schema.optional),
  horizonDays: HorizonDays.pipe(Schema.optional),
  scratchCleanup: Schema.Boolean.pipe(Schema.optional),
  toolLabels: Schema.Boolean.pipe(Schema.optional),
  needsTaxonomy: ModelV2.Requirement.pipe(Schema.optional),
  directory: Schema.String.pipe(Schema.optional),
  fullAccess: Schema.Boolean.pipe(Schema.optional),
  strict: StrictDetail.pipe(Schema.optional),
  kind: Schema.Literals(["agent", "chat", "human"]).pipe(Schema.optional),
  operationMode: Schema.Literals(["interactive", "unattended"]).pipe(Schema.optional),
  exitReminders: Schema.Boolean.pipe(Schema.optional),
  waitForInput: Schema.Boolean.pipe(Schema.optional),
  toolClock: Schema.Boolean.pipe(Schema.optional),
  wakeFeeling: Schema.Boolean.pipe(Schema.optional),
  wakeMinutes: PositiveInt.pipe(Schema.optional),
  wakeClock: Schema.Boolean.pipe(Schema.optional),
  newDayFeeling: Schema.Boolean.pipe(Schema.optional),
  perplexity: Schema.Boolean.pipe(Schema.optional),
  perplexityThreshold: Schema.Number.pipe(Schema.optional),
  perplexitySelfAssess: Schema.Boolean.pipe(Schema.optional),
  geneStatistics: Schema.Boolean.pipe(Schema.optional),
  introspection: Schema.Boolean.pipe(Schema.optional),
  waitReply: Schema.String.pipe(Schema.optional),
  goal: Schema.String.pipe(Schema.optional),
  teamCoordination: Schema.Boolean.pipe(Schema.optional),
  contextBudget: Schema.Boolean.pipe(Schema.optional),
  surgicalEdits: Schema.Boolean.pipe(Schema.optional),
  quality: Schema.Boolean.pipe(Schema.optional),
  qualityConfig: QualityConfig.pipe(Schema.optional),
  context: ConfigContext.Info.pipe(Schema.optional),
  compaction: ConfigCompaction.Info.pipe(Schema.optional),
  affective: Schema.Union([Schema.Boolean, AffectiveDetail]).pipe(Schema.optional),
  nudges: ConfigNudge.List.pipe(Schema.optional),
  tools: Schema.Record(Schema.String, Schema.Boolean).pipe(Schema.optional),
  adhocTools: ConfigAdhocTools.Info.pipe(Schema.optional),
  reasoningBudget: Schema.Union([NonNegativeInt, Schema.Literal("unlimited")]).pipe(Schema.optional),
  maxToolTimeoutMs: PositiveInt.pipe(Schema.optional),
  schedulerSliceMinutes: PositiveInt.pipe(Schema.optional),
  noSubstitute: Schema.Boolean.pipe(Schema.optional),
  stuckCompactionThreshold: PositiveInt.pipe(Schema.optional),
  runtimeHeartbeatMinutes: PositiveInt.pipe(Schema.optional),
  unansweredMessageNudges: Schema.Boolean.pipe(Schema.optional),
  colleagueMessageIntervalMinutes: PositiveInt.pipe(Schema.optional),
  description: Schema.String.pipe(Schema.optional),
  mode: Schema.Literals(["subagent", "primary", "all"]).pipe(Schema.optional),
  hidden: Schema.Boolean.pipe(Schema.optional),
  color: Color.pipe(Schema.optional),
  steps: PositiveInt.pipe(Schema.optional),
  disabled: Schema.Boolean.pipe(Schema.optional),
}) {}
