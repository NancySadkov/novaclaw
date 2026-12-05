import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/unstable/httpapi"
import { InvalidRequestError } from "../errors"

export const ClockState = Schema.Struct({
  now: Schema.Number,
  simulated: Schema.Boolean,
})

export const ClockGroup = HttpApiGroup.make("server.clock")
  .add(
    HttpApiEndpoint.get("clock.get", "/api/clock", {
      success: ClockState,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.clock.get",
        summary: "The instance's time",
        description:
          "The time this instance's colleagues live by, in milliseconds since 1970, and whether it is simulated. " +
          "It is the real time unless a developer instance was started with --simulated-clock and set.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.put("clock.set", "/api/clock", {
      payload: Schema.Struct({ at: Schema.NullOr(Schema.Number) }),
      success: ClockState,
      error: InvalidRequestError,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.clock.set",
        summary: "Move a developer instance's clock",
        description:
          "Sets the time colleagues live by to `at` (milliseconds since 1970), from their next turn on; null returns " +
          "to the real time. Only an instance started with --simulated-clock accepts it, so a long test can live " +
          "months in an afternoon; every other instance refuses, and clears any simulated time when it starts.",
      }),
    ),
  )
  .annotateMerge(
    OpenApi.annotations({
      title: "clock",
      description: "The time colleagues live by: real, or moved by a developer instance's test.",
    }),
  )
