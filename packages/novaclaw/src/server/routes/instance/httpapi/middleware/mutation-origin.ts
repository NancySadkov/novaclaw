import { Effect } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/unstable/http"
import { CorsConfig, isAllowedRequestOrigin, type CorsOptions } from "@novaclaw/server/cors"

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"])

export const refusesMutation = (input: {
  readonly method: string
  readonly origin: string | undefined
  readonly host: string | undefined
  readonly cors: CorsOptions | undefined
}): boolean =>
  MUTATING.has(input.method) && !isAllowedRequestOrigin(input.origin, input.host, input.cors)

export const mutationOriginLayer = HttpRouter.middleware<{ handles: unknown }>()((effect) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    const cors = yield* CorsConfig
    if (
      refusesMutation({
        method: request.method,
        origin: request.headers["origin"],
        host: request.headers["host"],
        cors,
      })
    )
      return yield* refuse(request)
    return yield* effect
  }),
).layer

const refuse = (request: HttpServerRequest.HttpServerRequest) =>
  Effect.sync(() =>
    console.error(
      `[novaclaw] refused a ${request.method} carrying a foreign Origin: ${request.headers["origin"]} ` +
        `(host ${request.headers["host"]}, route ${request.url})`,
    ),
  ).pipe(
    Effect.as(
      HttpServerResponse.jsonUnsafe(
        {
          message: `Forbidden origin: a ${request.method} carrying a foreign Origin is refused`,
          kind: "forbidden_origin",
          origin: request.headers["origin"],
        },
        { status: 403 },
      ),
    ),
  )
