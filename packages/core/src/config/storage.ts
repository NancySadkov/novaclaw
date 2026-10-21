export * as ConfigStorage from "./storage"

import { Schema } from "effect"

export const DEFAULT_DATABASE_MIB = 2048
export const DEFAULT_PRUNE_HOURS = 3

export const DEFAULT_WORKER_MEMORY_LIMIT_MIB = 0
export const MAX_WORKER_MEMORY_LIMIT_MIB = 65536

export class Info extends Schema.Class<Info>("ConfigV2.Storage")({
  max_database_mib: Schema.Int.check(Schema.isBetween({ minimum: 512, maximum: 32768 })).pipe(Schema.optional),
  prune_interval_hours: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 24 })).pipe(Schema.optional),
  worker_memory_limit_mib: Schema.Int.check(
    Schema.isBetween({ minimum: 0, maximum: MAX_WORKER_MEMORY_LIMIT_MIB }),
  ).pipe(Schema.optional),
}) {}
