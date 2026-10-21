export * as SessionStrict from "./session-strict"

import { Schema } from "effect"
import { optional } from "./schema"

export const Override = Schema.Struct({
  enabled: Schema.Boolean.pipe(optional),
  attempts: Schema.Finite.pipe(optional),
  wallMinutes: Schema.Finite.pipe(optional),
}).annotate({ identifier: "Session.StrictOverride" })
export interface Override extends Schema.Schema.Type<typeof Override> {}
