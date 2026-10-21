export * as SessionReceipt from "./session-receipt"

import { Schema } from "effect"


export const Check = Schema.Struct({
  label: Schema.String,
  command: Schema.String,
  outcome: Schema.String,
  exitCode: Schema.NullOr(Schema.Finite),
  timedOut: Schema.Boolean,
  durationMs: Schema.NullOr(Schema.Finite),
  at: Schema.Finite,
}).annotate({ identifier: "SessionReceipt.Check" })

export const PlanItem = Schema.Struct({
  content: Schema.String,
  status: Schema.String,
  priority: Schema.String,
  position: Schema.Finite,
}).annotate({ identifier: "SessionReceipt.PlanItem" })

export const PolicyDecision = Schema.Struct({
  toolCallID: Schema.String,
  tool: Schema.String,
  decision: Schema.String,
  detail: Schema.String,
  providers: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      outcome: Schema.String,
      detail: Schema.optional(Schema.String),
    }),
  ),
  patched: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  at: Schema.Finite,
}).annotate({ identifier: "SessionReceipt.PolicyDecision" })

export const Info = Schema.Struct({
  attemptID: Schema.String,
  generation: Schema.Finite,
  state: Schema.String,
  startedAt: Schema.Finite,
  declaredPlan: Schema.Array(PlanItem),
  checks: Schema.Array(Check),
  policies: Schema.Array(PolicyDecision),
  servedBy: Schema.Array(Schema.String),
  children: Schema.Array(Schema.String),
}).annotate({ identifier: "SessionReceipt.Info" })
export type Info = typeof Info.Type
