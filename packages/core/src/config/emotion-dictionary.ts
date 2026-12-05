export * as ConfigEmotionDictionary from "./emotion-dictionary"

import { Schema } from "effect"

const Settings = {
  cap: Schema.Finite.pipe(Schema.optional).annotate({ description: "The most its strength reaches, 0 to 1" }),
  lifespan: Schema.NullOr(Schema.Finite).pipe(Schema.optional).annotate({
    description: "Seconds its lingering part takes to fade to half; null: it never fades",
  }),
  decay: Schema.Finite.pipe(Schema.optional).annotate({ description: "Tokens of thinking its strength takes to fade to half" }),
}

export class Info extends Schema.Class<Info>("ConfigV2.EmotionDictionary")({
  overrides: Schema.Record(Schema.String, Schema.Struct(Settings)).pipe(Schema.optional).annotate({
    description: "Built-in emotions the user tuned, by id (pain, grief, embarrassed, ...)",
  }),
  custom: Schema.Array(
    Schema.Struct({
      word: Schema.String.annotate({ description: "The feeling in one word or a short phrase, as the classifier reads it" }),
      icon: Schema.String.pipe(Schema.optional),
      ...Settings,
    }),
  )
    .pipe(Schema.optional)
    .annotate({ description: "Emotions the user added; the classifier can pick them like the built-in ones" }),
}) {}
