export * as UnknownReason from "./unknown-reason"

import { Schema } from "effect"

export const Reason = Schema.Literals(["not-applicable", "not-measured", "measurement-failed", "incomplete"]).annotate(
  { identifier: "UnknownReason" },
)
export type Reason = typeof Reason.Type

export const STOPS_THE_READER: Reason = "not-applicable"

export const isObtainable = (reason: Reason): boolean => reason === "not-measured"

export const isFloor = (reason: Reason): boolean => reason === "incomplete"

export const FROM_EXISTING_SPELLING: Readonly<Record<string, Reason>> = {
  unsampled: "not-measured",
  discarded: "measurement-failed",
  "complete:false": "incomplete",
  "exit_code:null-on-refusal": "not-applicable",
  "enclosure:win32": "not-measured",
  "local-runtime:unknown": "measurement-failed",
}
