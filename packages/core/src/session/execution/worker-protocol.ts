export * as SessionWorkerProtocol from "./worker-protocol"

import { Schema } from "effect"
import { WorkProject } from "@novaclaw/schema/work-project"
import { PositiveInt } from "../../schema"
import { SessionSchema } from "../schema"
import type { SessionExecutionAttempt } from "../execution-attempt"
import type { SessionScheduler } from "../scheduler"
import { EventV2 } from "../../event"
import { AccessRequest } from "../../access-request"
import { Event } from "@novaclaw/schema/event"
import { Model } from "@novaclaw/schema/model"
import { SessionMessage } from "@novaclaw/schema/session-message"
import { SystemContext } from "../../system-context/index"
import { Location } from "../../location"

export const VERSION = 1 as const
export const MAX_MESSAGE_BYTES = 64 * 1024 * 1024

const Identity = {
  version: Schema.Literal(VERSION),
  sessionID: SessionSchema.ID,
  attemptID: Schema.String,
  generation: PositiveInt,
}

export const ProjectResult = Schema.Struct({
  ...Identity,
  type: Schema.Literal("project-result"),
  requestID: Schema.String,
  outcome: Schema.Literals(["ok", "refused", "rejected"]),
  snapshot: Schema.optional(WorkProject.Snapshot),
  reason: Schema.optional(Schema.String),
})

export const ProjectRequest = Schema.Struct({
  ...Identity,
  type: Schema.Literal("project-request"),
  requestID: Schema.String,
  input: WorkProject.Command,
})

export const Start = Schema.Struct({
  ...Identity,
  type: Schema.Literal("start"),
  location: Location.Ref,
  force: Schema.Boolean,
}).annotate({ identifier: "SessionWorker.Start" })

export const Interrupt = Schema.Struct({
  ...Identity,
  type: Schema.Literal("interrupt"),
}).annotate({ identifier: "SessionWorker.Interrupt" })

export const StopCommand = Schema.Struct({
  ...Identity,
  type: Schema.Literal("stop-command"),
  commandID: Schema.String,
  reason: Schema.String,
}).annotate({ identifier: "SessionWorker.StopCommand" })

export const ConfigChanged = Schema.Struct({
  ...Identity,
  type: Schema.Literal("config-changed"),
  domains: Schema.Array(Schema.String),
}).annotate({ identifier: "SessionWorker.ConfigChanged" })

export const EventPublished = Schema.Struct({
  ...Identity,
  type: Schema.Literal("event-published"),
  requestID: Schema.String,
  eventID: EventV2.ID,
  durable: Schema.Struct({ aggregateID: Schema.String, seq: Schema.Int, version: Schema.Int }).pipe(Schema.optional),
}).annotate({ identifier: "SessionWorker.EventPublished" })

export const EventRejected = Schema.Struct({
  ...Identity,
  type: Schema.Literal("event-rejected"),
  requestID: Schema.String,
  error: Schema.String,
}).annotate({ identifier: "SessionWorker.EventRejected" })

const DeviceReplyBase = { ...Identity, requestID: Schema.String }
export const DeviceAdmitted = Schema.Struct({
  ...DeviceReplyBase,
  type: Schema.Literal("device-admitted"),
  admission: Schema.Literals(["held", "granted"]),
}).annotate({ identifier: "SessionWorker.DeviceAdmitted" })
export const DeviceReleased = Schema.Struct({
  ...DeviceReplyBase,
  type: Schema.Literal("device-released"),
}).annotate({ identifier: "SessionWorker.DeviceReleased" })
export const DeviceRevoked = Schema.Struct({
  ...DeviceReplyBase,
  type: Schema.Literal("device-revoked"),
  revoked: Schema.Boolean,
}).annotate({ identifier: "SessionWorker.DeviceRevoked" })
export const DeviceSliceHeldResult = Schema.Struct({
  ...DeviceReplyBase,
  type: Schema.Literal("device-slice-held-result"),
  held: Schema.Boolean,
}).annotate({ identifier: "SessionWorker.DeviceSliceHeldResult" })
export const DeviceRefreshed = Schema.Struct({
  ...DeviceReplyBase,
  type: Schema.Literal("device-refreshed"),
}).annotate({ identifier: "SessionWorker.DeviceRefreshed" })
export const DeviceReported = Schema.Struct({
  ...DeviceReplyBase,
  type: Schema.Literal("device-reported"),
}).annotate({ identifier: "SessionWorker.DeviceReported" })
export const DeviceRejected = Schema.Struct({
  ...DeviceReplyBase,
  type: Schema.Literal("device-rejected"),
  error: Schema.String,
}).annotate({ identifier: "SessionWorker.DeviceRejected" })

export const AccessResult = Schema.Struct({
  ...Identity,
  type: Schema.Literal("access-result"),
  requestID: Schema.String,
  outcome: Schema.Literals(["allowed", "denied", "rejected", "session-missing"]),
  denial: AccessRequest.Denial.pipe(Schema.optional),
  folders: AccessRequest.Folders.pipe(Schema.optional),
}).annotate({ identifier: "SessionWorker.AccessResult" })

export const ColleagueResultMessage = Schema.Struct({
  ...Identity,
  type: Schema.Literal("colleague-result"),
  requestID: Schema.String,
  outcome: Schema.Literals([
    "delivered",
    "group-delivered",
    "prompted",
    "refused",
    "hired",
    "hire-refused",
    "retired",
    "organized",
    "organization-refused",
    "rejected",
  ]),
  reason: Schema.String.pipe(Schema.optional),
  started: Schema.Boolean.pipe(Schema.optional),
  human: Schema.Boolean.pipe(Schema.optional),
  recipient: Schema.String.pipe(Schema.optional),
  redirected: Schema.Boolean.pipe(Schema.optional),
  deferred: Schema.String.pipe(Schema.optional),
  delivered: Schema.Array(Schema.String).pipe(Schema.optional),
  missing: Schema.Array(Schema.String).pipe(Schema.optional),
  conversation: Schema.String.pipe(Schema.optional),
  hiredID: Schema.String.pipe(Schema.optional),
  hiredName: Schema.String.pipe(Schema.optional),
  chatID: Schema.String.pipe(Schema.optional),
}).annotate({ identifier: "SessionWorker.ColleagueResult" })

export const LocalModelResult = Schema.Struct({
  ...Identity,
  type: Schema.Literal("local-model-result"),
  requestID: Schema.String,
  outcome: Schema.Literals(["ok", "failed", "rejected"]),
  value: Schema.Unknown.pipe(Schema.optional),
  reason: Schema.String.pipe(Schema.optional),
}).annotate({ identifier: "SessionWorker.LocalModelResult" })

export const DriveStateResult = Schema.Struct({
  ...Identity,
  type: Schema.Literal("drive-state-result"),
  requestID: Schema.String,
  outcome: Schema.Literals(["ok", "failed", "rejected"]),
  value: Schema.Unknown.pipe(Schema.optional),
  reason: Schema.String.pipe(Schema.optional),
}).annotate({ identifier: "SessionWorker.DriveStateResult" })

export const LinkResult = Schema.Struct({
  ...Identity,
  type: Schema.Literal("link-result"),
  requestID: Schema.String,
  outcome: Schema.Literals(["ok", "failed", "rejected"]),
  value: Schema.Unknown.pipe(Schema.optional),
  reason: Schema.String.pipe(Schema.optional),
}).annotate({ identifier: "SessionWorker.LinkResult" })

const ProviderRecoveryWire = Schema.Struct({
  attemptID: Event.ID,
  assistantMessageID: SessionMessage.ID,
  model: Model.Ref,
  startedAt: Schema.Finite,
  toolProtocol: Schema.Boolean,
})
export const ExecutionResult = Schema.Struct({
  ...Identity,
  type: Schema.Literal("execution-result"),
  requestID: Schema.String,
  outcome: Schema.Literals(["applied", "rejected", "yield"]),
  recovery: ProviderRecoveryWire.pipe(Schema.optional),
  error: Schema.String.pipe(Schema.optional),
}).annotate({ identifier: "SessionWorker.ExecutionResult" })

export const HostMessage = Schema.Union([
  Start,
  Interrupt,
  StopCommand,
  ConfigChanged,
  EventPublished,
  EventRejected,
  DeviceAdmitted,
  DeviceReleased,
  DeviceRevoked,
  DeviceSliceHeldResult,
  DeviceRefreshed,
  DeviceReported,
  DeviceRejected,
  AccessResult,
  LocalModelResult,
  DriveStateResult,
  LinkResult,
  ColleagueResultMessage,
  ProjectResult,
  ExecutionResult,
]).annotate({ identifier: "SessionWorker.HostMessage" })
export type HostMessage = typeof HostMessage.Type

export const Ready = Schema.Struct({
  ...Identity,
  type: Schema.Literal("ready"),
  workerPID: PositiveInt,
}).annotate({ identifier: "SessionWorker.Ready" })

export const Heartbeat = Schema.Struct({
  ...Identity,
  type: Schema.Literal("heartbeat"),
  at: Schema.Finite,
}).annotate({ identifier: "SessionWorker.Heartbeat" })

export const RpcCancel = Schema.Struct({
  ...Identity,
  type: Schema.Literal("rpc-cancel"),
  requestID: Schema.String,
}).annotate({ identifier: "SessionWorker.RpcCancel" })

export const Settled = Schema.Struct({
  ...Identity,
  type: Schema.Literal("settled"),
}).annotate({ identifier: "SessionWorker.Settled" })

export const Yielded = Schema.Struct({
  ...Identity,
  type: Schema.Literal("yielded"),
}).annotate({ identifier: "SessionWorker.Yielded" })

export const Failed = Schema.Struct({
  ...Identity,
  type: Schema.Literal("failed"),
  classification: Schema.String,
  detail: Schema.String.pipe(Schema.optional),
}).annotate({ identifier: "SessionWorker.Failed" })

export const PublishEvent = Schema.Struct({
  ...Identity,
  type: Schema.Literal("publish-event"),
  requestID: Schema.String,
  eventType: Schema.String,
  data: Schema.Unknown,
  metadata: Schema.Record(Schema.String, Schema.Unknown).pipe(Schema.optional),
}).annotate({ identifier: "SessionWorker.PublishEvent" })

const DeviceRequestBase = {
  ...Identity,
  requestID: Schema.String,
  deviceKey: Schema.String,
}
export const DeviceAdmit = Schema.Struct({
  ...DeviceRequestBase,
  type: Schema.Literal("device-admit"),
  sessionClass: Schema.Literals(["interactive", "interactive-focused", "sub-agent", "goal-oriented", "cron"]),
  priority: Schema.Finite.pipe(Schema.optional),
  background: Schema.Boolean.pipe(Schema.optional),
  concurrency: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).pipe(Schema.optional),
  minRunMs: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).pipe(Schema.optional),
  sliceMs: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).pipe(Schema.optional),
  locality: Schema.Literals(["local", "lan", "remote"]).pipe(Schema.optional),
}).annotate({ identifier: "SessionWorker.DeviceAdmit" })
export const DeviceRelease = Schema.Struct({
  ...DeviceRequestBase,
  type: Schema.Literal("device-release"),
  midTurn: Schema.Boolean.pipe(Schema.optional),
  idle: Schema.Boolean.pipe(Schema.optional),
}).annotate({ identifier: "SessionWorker.DeviceRelease" })

type DroppedOnTheWire<Input, Wire> = Exclude<keyof Input, keyof Wire>
export const releaseCarriesEveryField: [DroppedOnTheWire<Omit<SessionScheduler.ReleaseInput, "sessionID">, typeof DeviceRelease.Type>] extends [never] ? true : false = true
export const admitCarriesEveryField: [DroppedOnTheWire<Omit<SessionScheduler.AdmitInput, "sessionID" | "ephemeral">, typeof DeviceAdmit.Type>] extends [never] ? true : false = true
export const DeviceAwaitRevocation = Schema.Struct({
  ...DeviceRequestBase,
  type: Schema.Literal("device-await-revocation"),
}).annotate({ identifier: "SessionWorker.DeviceAwaitRevocation" })
export const DeviceSliceHeld = Schema.Struct({
  ...DeviceRequestBase,
  type: Schema.Literal("device-slice-held"),
}).annotate({ identifier: "SessionWorker.DeviceSliceHeld" })
export const DeviceRefresh = Schema.Struct({
  ...DeviceRequestBase,
  type: Schema.Literal("device-refresh"),
}).annotate({ identifier: "SessionWorker.DeviceRefresh" })
export const DeviceReport = Schema.Struct({
  ...DeviceRequestBase,
  type: Schema.Literal("device-report"),
  costTokens: Schema.Finite,
  prefillMs: Schema.Finite.pipe(Schema.optional),
}).annotate({ identifier: "SessionWorker.DeviceReport" })

export type ColleagueRequestInput = (typeof ColleagueRequest.Type)["input"]

export const ColleagueRequest = Schema.Struct({
  ...Identity,
  type: Schema.Literal("colleague-request"),
  requestID: Schema.String,
  input: Schema.Union([
    Schema.Struct({
      op: Schema.Literal("ask"),
      colleague: Schema.String,
      message: Schema.String,
    }),
    Schema.Struct({
      op: Schema.Literal("hire"),
      title: Schema.String,
      brief: Schema.String,
    }),
    Schema.Struct({ op: Schema.Literal("retire"), colleague: Schema.String }),
    Schema.Struct({ op: Schema.Literal("set_superior"), colleague: Schema.String, superior: Schema.String }),
    Schema.Struct({
      op: Schema.Literal("ask_group"),
      colleagues: Schema.Array(Schema.String),
      message: Schema.String,
    }),
    Schema.Struct({
      op: Schema.Literal("prompt"),
      colleague: Schema.String,
      message: Schema.String,
    }),
  ]),
}).annotate({ identifier: "SessionWorker.ColleagueRequest" })

export const LOCAL_MODEL_OPS = ["ensure"] as const
export type LocalModelOp = (typeof LOCAL_MODEL_OPS)[number]

export const LocalModelRequest = Schema.Struct({
  ...Identity,
  type: Schema.Literal("local-model-request"),
  requestID: Schema.String,
  op: Schema.Literals(LOCAL_MODEL_OPS),
  args: Schema.Array(Schema.Unknown),
}).annotate({ identifier: "SessionWorker.LocalModelRequest" })

export const DRIVE_STATE_OPS = ["load", "save"] as const
export type DriveStateOp = (typeof DRIVE_STATE_OPS)[number]

export const DriveStateRequest = Schema.Struct({
  ...Identity,
  type: Schema.Literal("drive-state-request"),
  requestID: Schema.String,
  op: Schema.Literals(DRIVE_STATE_OPS),
  args: Schema.Array(Schema.Unknown),
}).annotate({ identifier: "SessionWorker.DriveStateRequest" })

export const LINK_OPS = ["devices", "call"] as const
export type LinkOp = (typeof LINK_OPS)[number]

export const LinkRequest = Schema.Struct({
  ...Identity,
  type: Schema.Literal("link-request"),
  requestID: Schema.String,
  op: Schema.Literals(LINK_OPS),
  args: Schema.Array(Schema.Unknown),
}).annotate({ identifier: "SessionWorker.LinkRequest" })

export const AccessCheck = Schema.Struct({
  ...Identity,
  type: Schema.Literal("access-check"),
  requestID: Schema.String,
  input: AccessRequest.Request,
  folders: Schema.Literal(true).pipe(Schema.optional),
}).annotate({ identifier: "SessionWorker.AccessCheck" })

const ExecutionRequestBase = { ...Identity, requestID: Schema.String }
export const ExecutionCooperate = Schema.Struct({
  ...ExecutionRequestBase,
  type: Schema.Literal("execution-cooperate"),
}).annotate({ identifier: "SessionWorker.ExecutionCooperate" })
export const ExecutionAdvance = Schema.Struct({
  ...ExecutionRequestBase,
  type: Schema.Literal("execution-advance"),
  phase: Schema.Literals(["drain", "waiting", "provider", "tool", "maintenance"]),
  checkpoint: Schema.Literals(["clear", "mark", "keep"]),
}).annotate({ identifier: "SessionWorker.ExecutionAdvance" })
export const ExecutionToolDispatched = Schema.Struct({
  ...ExecutionRequestBase,
  type: Schema.Literal("execution-tool-dispatched"),
  callID: Schema.String,
  name: Schema.String,
  sideEffect: Schema.Literals(["read", "idempotent-write", "non-idempotent", "external-unknown"]),
}).annotate({ identifier: "SessionWorker.ExecutionToolDispatched" })
export const ExecutionToolSettled = Schema.Struct({
  ...ExecutionRequestBase,
  type: Schema.Literal("execution-tool-settled"),
  callID: Schema.String,
}).annotate({ identifier: "SessionWorker.ExecutionToolSettled" })
export const ExecutionProviderStarted = Schema.Struct({
  ...ExecutionRequestBase,
  type: Schema.Literal("execution-provider-started"),
  recovery: ProviderRecoveryWire,
}).annotate({ identifier: "SessionWorker.ExecutionProviderStarted" })
export const ExecutionProviderToolProtocol = Schema.Struct({
  ...ExecutionRequestBase,
  type: Schema.Literal("execution-provider-tool-protocol"),
}).annotate({ identifier: "SessionWorker.ExecutionProviderToolProtocol" })
export const ExecutionProviderSettled = Schema.Struct({
  ...ExecutionRequestBase,
  type: Schema.Literal("execution-provider-settled"),
  providerAttemptID: Schema.String,
}).annotate({ identifier: "SessionWorker.ExecutionProviderSettled" })
export const ExecutionServedBy = Schema.Struct({
  ...ExecutionRequestBase,
  type: Schema.Literal("execution-served-by"),
  fingerprint: Schema.String,
}).annotate({ identifier: "SessionWorker.ExecutionServedBy" })
export const ExecutionProviderRecovery = Schema.Struct({
  ...ExecutionRequestBase,
  type: Schema.Literal("execution-provider-recovery"),
}).annotate({ identifier: "SessionWorker.ExecutionProviderRecovery" })
export const ExecutionContextUpdated = Schema.Struct({
  ...ExecutionRequestBase,
  type: Schema.Literal("execution-context-updated"),
  messageID: SessionMessage.ID,
  timestamp: Schema.Finite,
  text: Schema.String,
  snapshot: SystemContext.Snapshot,
}).annotate({ identifier: "SessionWorker.ExecutionContextUpdated" })
export type ExecutionRequest =
  | typeof ExecutionCooperate.Type
  | typeof ExecutionAdvance.Type
  | typeof ExecutionToolDispatched.Type
  | typeof ExecutionToolSettled.Type
  | typeof ExecutionProviderStarted.Type
  | typeof ExecutionProviderToolProtocol.Type
  | typeof ExecutionProviderSettled.Type
  | typeof ExecutionProviderRecovery.Type
  | typeof ExecutionServedBy.Type
  | typeof ExecutionContextUpdated.Type

export const WorkerMessage = Schema.Union([
  Ready,
  Heartbeat,
  RpcCancel,
  ConfigChanged,
  Settled,
  Yielded,
  Failed,
  PublishEvent,
  DeviceAdmit,
  DeviceRelease,
  DeviceAwaitRevocation,
  DeviceSliceHeld,
  DeviceRefresh,
  DeviceReport,
  AccessCheck,
  LocalModelRequest,
  DriveStateRequest,
  LinkRequest,
  ColleagueRequest,
  ProjectRequest,
  ExecutionAdvance,
  ExecutionCooperate,
  ExecutionToolDispatched,
  ExecutionToolSettled,
  ExecutionProviderStarted,
  ExecutionProviderToolProtocol,
  ExecutionProviderSettled,
  ExecutionProviderRecovery,
  ExecutionServedBy,
  ExecutionContextUpdated,
]).annotate({ identifier: "SessionWorker.WorkerMessage" })
export type WorkerMessage = typeof WorkerMessage.Type

export type DecodeResult<A> =
  | { readonly ok: true; readonly message: A }
  | { readonly ok: false; readonly error: string }

export const byteLength = (value: string) => new TextEncoder().encode(value).byteLength

const decodeLine = <A>(decode: (input: unknown) => A, line: string): DecodeResult<A> => {
  if (byteLength(line) > MAX_MESSAGE_BYTES) return { ok: false, error: "worker message exceeds the 64 MiB limit" }
  let parsed: unknown
  try {
    parsed = JSON.parse(line)
  } catch {
    return { ok: false, error: "worker message is not valid JSON" }
  }
  try {
    return { ok: true, message: decode(parsed) }
  } catch {
    return { ok: false, error: "worker message does not match protocol version 1" }
  }
}

const decodeHost = Schema.decodeUnknownSync(HostMessage)
const decodeWorker = Schema.decodeUnknownSync(WorkerMessage)

export const decodeHostLine = (line: string): DecodeResult<HostMessage> => decodeLine(decodeHost, line)
export const decodeWorkerLine = (line: string): DecodeResult<WorkerMessage> => decodeLine(decodeWorker, line)
export const encodeLine = (message: HostMessage | WorkerMessage) => `${JSON.stringify(message)}\n`

export function owns(lease: SessionExecutionAttempt.Lease, message: HostMessage | WorkerMessage): boolean {
  return (
    message.sessionID === lease.sessionID &&
    message.attemptID === lease.attemptID &&
    message.generation === lease.generation
  )
}
