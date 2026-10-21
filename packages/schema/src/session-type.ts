export * as SessionType from "./session-type"

import { Schema } from "effect"

export const Info = Schema.Literals(["interactive", "sub-agent", "goal-oriented"])
export type Info = typeof Info.Type
