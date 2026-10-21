import { Effect } from "effect"
import { HttpServerResponse } from "effect/unstable/http"
import { HttpApiMiddleware } from "effect/unstable/httpapi"
import { InvalidRequestError } from "../errors"
import { Log } from "@novaclaw/schema/log"

const REASON_LIMIT = 1024
function truncateReason(reason: string) {
  if (reason.length <= REASON_LIMIT) return reason
  return reason.slice(0, REASON_LIMIT) + `… (${reason.length - REASON_LIMIT} more chars)`
}

export class ExperimentalSchemaErrorMiddleware extends HttpApiMiddleware.Service<ExperimentalSchemaErrorMiddleware>()(
  "@novaclaw/ExperimentalHttpApiSchemaError",
  {
    error: InvalidRequestError,
  },
) {}

export const schemaErrorLayer = HttpApiMiddleware.layerSchemaErrorTransform(
  ExperimentalSchemaErrorMiddleware,
  (error, context) => {
    const reason = truncateReason(error.cause.message)
    const response = context.endpoint.path.startsWith("/api/")
      ? Effect.fail(
          new InvalidRequestError({
            message: reason,
            kind: error.kind,
          }),
        )
      : Effect.succeed(
          HttpServerResponse.jsonUnsafe(
            { name: "BadRequest", data: { message: reason, kind: error.kind } },
            { status: 400 },
          ),
        )
    return Log.event("server.schema.rejection", { "server.kind": error.kind, "server.reason": reason }).pipe(
      Effect.andThen(response),
    )
  },
)
