export * as Messenger from "./messenger"

import { Schema } from "effect"
import { define, inventory } from "./event"
import { ascending } from "./identifier"
import { Integration } from "./integration"
import { Credential } from "./credential"
import { SessionID } from "./session-id"
import { optional, statics } from "./schema"


export const AccountID = Schema.String.check(Schema.isStartsWith("msa_")).pipe(
  Schema.brand("Messenger.AccountID"),
  statics((schema) => ({ create: () => schema.make("msa_" + ascending()) })),
)
export type AccountID = typeof AccountID.Type

export const BindingID = Schema.String.check(Schema.isStartsWith("msb_")).pipe(
  Schema.brand("Messenger.BindingID"),
  statics((schema) => ({ create: () => schema.make("msb_" + ascending()) })),
)
export type BindingID = typeof BindingID.Type

export const Trust = Schema.Literals(["operator", "client", "audience"]).annotate({
  identifier: "Messenger.Trust",
})
export type Trust = typeof Trust.Type

export const ContactTrust = Schema.Literals(["operator", "client", "blocked"]).annotate({
  identifier: "Messenger.ContactTrust",
})
export type ContactTrust = typeof ContactTrust.Type

export const ChatKind = Schema.Literals(["dm", "group", "channel", "thread", "mailbox", "topic"]).annotate({
  identifier: "Messenger.ChatKind",
})
export type ChatKind = typeof ChatKind.Type

const SourceAccess = Schema.Literals(["unknown", "public", "private"]).annotate({
  identifier: "Messenger.SourceAccess",
})
export type SourceAccess = typeof SourceAccess.Type

export interface SourceLabel extends Schema.Schema.Type<typeof SourceLabel> {}
const SourceLabel = Schema.Struct({
  proposed: SourceAccess,
  declared: optional(SourceAccess),
}).annotate({ identifier: "Messenger.SourceLabel" })

export interface SourceDecision {
  readonly access: SourceAccess
  readonly by: "user" | "driver" | "default"
}

const UNLABELLED: SourceLabel = { proposed: "unknown" }

const resolveSource = (label: SourceLabel | undefined): SourceDecision => {
  if (label?.declared !== undefined) return { access: label.declared, by: "user" }
  if (label?.proposed === "private") return { access: "private", by: "driver" }
  return { access: "unknown", by: "default" }
}

const citable = (label: SourceLabel | undefined): boolean => resolveSource(label).access === "public"

export const Source = {
  Access: SourceAccess,
  Label: SourceLabel,
  UNLABELLED,
  resolve: resolveSource,
  citable,
} as const

export const BindingStatus = Schema.Literals(["active", "paused"]).annotate({
  identifier: "Messenger.BindingStatus",
})
export type BindingStatus = typeof BindingStatus.Type

export const AccountStatus = Schema.Union([
  Schema.Struct({ state: Schema.Literal("disabled") }),
  Schema.Struct({ state: Schema.Literal("airgapped") }),
  Schema.Struct({ state: Schema.Literal("connecting") }),
  Schema.Struct({ state: Schema.Literal("connected") }),
  Schema.Struct({ state: Schema.Literal("backoff"), until: Schema.Finite, message: Schema.String }),
  Schema.Struct({ state: Schema.Literal("challenge"), message: Schema.String }),
  Schema.Struct({ state: Schema.Literal("error"), message: Schema.String }),
])
  .pipe(Schema.toTaggedUnion("state"))
  .annotate({ identifier: "Messenger.AccountStatus" })
export type AccountStatus = typeof AccountStatus.Type

export interface Capabilities extends Schema.Schema.Type<typeof Capabilities> {}
export const Capabilities = Schema.Struct({
  listChats: Schema.Literals(["full", "seen", "none"]),
  files: Schema.Struct({
    up: Schema.Boolean,
    down: Schema.Boolean,
    maxBytes: optional(Schema.Finite),
  }),
  edits: Schema.Boolean,
  threads: Schema.Boolean,
  moderation: Schema.Struct({
    delete: Schema.Boolean,
    ban: Schema.Boolean,
    kick: Schema.Boolean,
    mute: Schema.Boolean,
    pin: Schema.Boolean,
    approve: optional(Schema.Boolean),
    lock: optional(Schema.Boolean),
  }),
  format: Schema.Literals(["plain", "markdown", "html"]),
  maxChars: Schema.Finite,
  maxBytes: optional(Schema.Finite),
}).annotate({ identifier: "Messenger.Capabilities" })

export const Auth = Schema.Literals(["login", "key", "none"]).annotate({ identifier: "Messenger.Auth" })
export type Auth = typeof Auth.Type

export interface DriverMeta extends Schema.Schema.Type<typeof DriverMeta> {}
export const DriverMeta = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  icon: Schema.String,
  auth: Auth,
  settings: Schema.Array(Integration.Prompt),
  loginPrompts: optional(Schema.Array(Integration.Prompt)),
  loginStyle: optional(Schema.Literals(["code", "browser"])),
  setup: optional(
    Schema.Struct({
      url: optional(Schema.String),
      urlLabel: optional(Schema.String),
      steps: Schema.Array(Schema.String),
    }),
  ),
  capabilities: Capabilities,
}).annotate({ identifier: "Messenger.DriverMeta" })

export const LoginAttemptID = Schema.String.check(Schema.isStartsWith("mla_")).pipe(
  Schema.brand("Messenger.LoginAttemptID"),
  statics((schema) => ({ create: () => schema.make("mla_" + ascending()) })),
)
export type LoginAttemptID = typeof LoginAttemptID.Type

export class LoginAttempt extends Schema.Class<LoginAttempt>("Messenger.LoginAttempt")({
  attemptID: LoginAttemptID,
  instructions: Schema.String,
  qrImage: optional(Schema.String),
  time: Schema.Struct({ created: Schema.Finite, expires: Schema.Finite }),
}) {}

export class LoginStatus extends Schema.Class<LoginStatus>("Messenger.LoginStatus")({
  status: Schema.Literals(["pending", "complete", "failed", "expired"]),
  message: optional(Schema.String),
  instructions: optional(Schema.String),
  qrImage: optional(Schema.String),
  time: Schema.Struct({ created: Schema.Finite, expires: Schema.Finite }),
}) {}

export class AccountInfo extends Schema.Class<AccountInfo>("Messenger.AccountInfo")({
  id: AccountID,
  agentID: Schema.String,
  driverID: Schema.String,
  label: Schema.String,
  enabled: Schema.Boolean,
  credentialID: optional(Credential.ID),
  settings: Schema.Record(Schema.String, Schema.String),
}) {}

export class ChatInfo extends Schema.Class<ChatInfo>("Messenger.ChatInfo")({
  accountID: AccountID,
  chatID: Schema.String,
  kind: ChatKind,
  title: Schema.String,
  lastSeen: Schema.Finite,
  access: SourceLabel,
}) {}

export class BindingInfo extends Schema.Class<BindingInfo>("Messenger.BindingInfo")({
  id: BindingID,
  accountID: AccountID,
  chatID: Schema.String,
  sessionID: SessionID,
  trust: Trust,
  status: BindingStatus,
}) {}

const AccountStatusChanged = define({
  type: "messenger.account.status",
  schema: { accountID: AccountID, status: AccountStatus },
})
const ChatSeen = define({
  type: "messenger.chat.seen",
  schema: { accountID: AccountID, chatID: Schema.String },
})
const BindingUpdated = define({
  type: "messenger.binding.updated",
  schema: { bindingID: BindingID, sessionID: SessionID },
})
export const Event = {
  AccountStatusChanged,
  ChatSeen,
  BindingUpdated,
  Definitions: inventory(AccountStatusChanged, ChatSeen, BindingUpdated),
}
