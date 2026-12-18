export * as AccessRequest from "./access-request"

import { Schema } from "effect"
import { SessionID } from "@novaclaw/schema/session-id"
import { Agent } from "@novaclaw/schema/agent"

export const Need = Schema.Literals(["read", "write", "privileged"])
export type Need = typeof Need.Type

export const Reason = Schema.Literals(["outside-folders", "plugin-door", "full-access-required", "unchecked"])
export type Reason = typeof Reason.Type

export const Request = Schema.Struct({
  sessionID: SessionID,
  agent: Agent.ID.pipe(Schema.optional),
  need: Need,
  subjects: Schema.Array(Schema.String),
  attachments: Schema.Array(Schema.String).pipe(Schema.optional),
}).annotate({ identifier: "Access.Request" })
export type Request = typeof Request.Type

export const Denial = Schema.Struct({
  need: Need,
  subjects: Schema.Array(Schema.String),
  reason: Reason,
  folders: Schema.Array(Schema.String),
}).annotate({ identifier: "Access.Denial" })
export type Denial = typeof Denial.Type

export const Folders = Schema.Struct({
  directory: Schema.String,
  full: Schema.Boolean,
  folders: Schema.Array(Schema.String),
  roots: Schema.Array(Schema.String),
  doors: Schema.Array(Schema.String),
}).annotate({ identifier: "Access.Folders" })
export type Folders = typeof Folders.Type
