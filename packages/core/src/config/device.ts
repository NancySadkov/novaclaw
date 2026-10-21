export * as ConfigDevice from "./device"

import { Schema } from "effect"

export const Locality = Schema.Literals(["local", "lan", "remote"])
export type Locality = typeof Locality.Type

export class Info extends Schema.Class<Info>("ConfigV2.Device")({
  endpoints: Schema.Array(Schema.String),
  concurrency: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).pipe(Schema.optional),
  minRunMs: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).pipe(Schema.optional),
  prefillTimeoutMs: Schema.Int.check(Schema.isBetween({ minimum: 10_000, maximum: 1_800_000 })).pipe(Schema.optional),
  locality: Locality.pipe(Schema.optional),
}) {}
