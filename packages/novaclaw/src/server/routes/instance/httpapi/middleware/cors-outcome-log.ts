import { Effect } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/unstable/http"
import { Log } from "@novaclaw/schema/log"

export const corsOutcomeLog = HttpRouter.middleware(
  (effect) =>
    Effect.gen(function* () {
      const response = yield* effect
      const request = yield* HttpServerRequest.HttpServerRequest
      if (request.method !== "OPTIONS") return response
      yield* record(request, response)
      return response
    }),
  { global: true },
)

const record = (
  request: HttpServerRequest.HttpServerRequest,
  response: HttpServerResponse.HttpServerResponse,
): Effect.Effect<void> => {
  const origin = request.headers["origin"]
  const allowOrigin = response.headers["access-control-allow-origin"]
  const status = response.status
  const base = {
    "server.route": request.url,
    "server.cors.method": request.headers["access-control-request-method"],
    "server.cors.status": status,
  } as const
  const asked = { ...base, "server.cors.headers": request.headers["access-control-request-headers"] }

  if (!origin) return Log.event("server.cors.preflight.noorigin", base)
  if (allowOrigin) return Log.event("server.cors.preflight.allowed", { ...asked, "server.cors.origin": origin })
  const kind = status >= 200 && status < 300 ? "refused" : "passthrough"
  return Log.event(
    kind === "refused" ? "server.cors.preflight.refused" : "server.cors.preflight.passthrough",
    { ...asked, "server.cors.origin": origin },
  )
}
