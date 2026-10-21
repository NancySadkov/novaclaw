export * as Quality from "./quality"

import { Schema } from "effect"


export const Commands = Schema.Struct({
  syntax: Schema.String.pipe(Schema.optional),
  check: Schema.String.pipe(Schema.optional),
  typecheck: Schema.String.pipe(Schema.optional),
  test: Schema.String.pipe(Schema.optional),
  lint: Schema.String.pipe(Schema.optional),
}).annotate({ identifier: "QualityCommands" })
export type Commands = Schema.Schema.Type<typeof Commands>

export const Config = Schema.Struct({
  enabled: Schema.Boolean.pipe(Schema.optional),
  cadence: Schema.Finite.pipe(Schema.optional),
  testTimeout: Schema.Finite.pipe(Schema.optional),
  commands: Commands.pipe(Schema.optional),
})

export const Detection = Schema.Struct({
  commands: Commands,
  evidence: Schema.Array(Schema.String),
}).annotate({ identifier: "QualityDetection" })
export type Detection = Schema.Schema.Type<typeof Detection>
