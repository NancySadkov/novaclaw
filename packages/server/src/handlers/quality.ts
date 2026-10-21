import { Location } from "@novaclaw/core/location"
import { QualityDetect } from "@novaclaw/core/session/runner/quality-detect"
import { Effect } from "effect"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import { handlerLayer, QualityApi } from "../handler-api"
import { response } from "../location"

export const QualityHandler = handlerLayer(
  HttpApiBuilder.group(QualityApi, "server.quality", (handlers) =>
    handlers.handle(
      "quality.detect",
      Effect.fn("v2.quality.detect")(function* () {
        return yield* response(
          Effect.gen(function* () {
            const location = yield* Location.Service
            const proposal = yield* QualityDetect.detect(location.directory)
            return { commands: proposal.commands, evidence: proposal.evidence }
          }),
        )
      }),
    ),
  ),
)
