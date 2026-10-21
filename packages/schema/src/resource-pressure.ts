export * as ResourcePressure from "./resource-pressure"

import { Schema } from "effect"
import { NonNegativeInt } from "./schema"


const Fraction = Schema.Finite.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(1))

export const Level = Schema.Struct({
  memory_used_fraction: Fraction.pipe(Schema.optional),
  memory_free_bytes: NonNegativeInt.pipe(Schema.optional),
  disk_free_bytes: NonNegativeInt.pipe(Schema.optional),
})
export type Level = typeof Level.Type

export const Info = Schema.Struct({
  warning: Level.pipe(Schema.optional),
  floor: Level.pipe(Schema.optional),
}).annotate({ identifier: "ResourcePressure" })
export type Info = typeof Info.Type
