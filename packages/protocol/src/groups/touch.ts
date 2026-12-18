import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/unstable/httpapi"
import { InvalidRequestError } from "../errors"

export const TouchKind = Schema.Struct({
  id: Schema.String,
  emoji: Schema.String,
  image: Schema.optional(Schema.String),
  label: Schema.String,
  given: Schema.String,
  felt: Schema.String,
  manner: Schema.String,
  action: Schema.optional(Schema.String),
  userOnly: Schema.optional(Schema.Boolean),
  builtin: Schema.Boolean,
  changed: Schema.Boolean,
})

export const TouchKindInput = Schema.Struct({
  emoji: Schema.optional(Schema.String),
  image: Schema.optional(Schema.String),
  label: Schema.optional(Schema.String),
  given: Schema.optional(Schema.String),
  felt: Schema.optional(Schema.String),
  manner: Schema.optional(Schema.String),
  action: Schema.optional(Schema.String),
  userOnly: Schema.optional(Schema.Boolean),
})

export const TouchGroup = HttpApiGroup.make("server.touch")
  .add(
    HttpApiEndpoint.get("touch.list", "/api/touch", {
      success: Schema.Struct({ kinds: Schema.Array(TouchKind) }),
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.touch.list",
        summary: "The touch palette",
        description:
          "Every touch the operator can give a colleague: the built-in ones, with any changes made to them, then the ones " +
          "the operator made, each with how it is worded. What a touch makes the colleague feel is not fixed: NovaGarb's " +
          "classifier picks it each time from the emotion dictionary, with a strength from faint to overwhelming.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.put("touch.put", "/api/touch/:id", {
      params: { id: Schema.String },
      payload: TouchKindInput,
      success: TouchKind,
      error: InvalidRequestError,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.touch.put",
        summary: "Make or change a touch",
        description:
          "Saves a touch under this id: its emoji or a small picture (a png, jpeg, webp or gif data URL up to 128 KB), its " +
          "label, how it is worded given (\"waves at you\") and felt (\"waved at you\") and its usual manner (gently, casually, sensually, intensely or roughly), and an optional action: hold, release, mute or unmute (empty for none). A touch marked userOnly stays the operator's alone: colleagues are never offered it. Changing a " +
          "built-in touch keeps it on the palette with the changes; at most 64 touches of your own.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.delete("touch.remove", "/api/touch/:id", {
      params: { id: Schema.String },
      success: Schema.Struct({ removed: Schema.Boolean }),
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.touch.remove",
        summary: "Remove a touch, or reset a built-in one",
        description: "Removes a touch the operator made; for a built-in touch, takes back the changes made to it.",
      }),
    ),
  )
  .annotateMerge(
    OpenApi.annotations({ title: "touch", description: "The touches the operator can give a colleague." }),
  )
