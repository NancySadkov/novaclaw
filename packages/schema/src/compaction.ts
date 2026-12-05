export * as CompactionSettings from "./compaction"

import { Schema } from "effect"
import { NonNegativeInt } from "./schema"

export const MAX_PROMPT_CHARS = 20_000

const ThresholdPercent = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))

export const Keep = Schema.Struct({
  tokens: NonNegativeInt.pipe(Schema.optional),
})

export const fields = {
  auto: Schema.Boolean.pipe(Schema.optional),
  prune: Schema.Boolean.pipe(Schema.optional),
  keep: Keep.pipe(Schema.optional),
  buffer: NonNegativeInt.pipe(Schema.optional),
  threshold: ThresholdPercent.pipe(Schema.optional),
  everyToolCalls: NonNegativeInt.pipe(Schema.optional).annotate({
    description:
      "Compact after this many tool calls since the last compaction, using the free context for the summary and replacing everything after the system prompt with it. 0 compacts only when the context is full",
  }),
  prompt: Schema.String.check(Schema.isMaxLength(MAX_PROMPT_CHARS)).pipe(Schema.optional).annotate({
    description: "The instruction the model gets to write the summary. Empty or absent uses the built-in prompt",
  }),
}

export const Info = Schema.Struct(fields)
