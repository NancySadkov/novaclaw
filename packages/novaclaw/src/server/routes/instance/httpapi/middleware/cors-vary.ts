import { Effect } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/unstable/http"
import { isAllowedRequestOrigin } from "@novaclaw/server/cors"


const withVaryOrigin = (response: HttpServerResponse.HttpServerResponse) => {
  const tokens = (response.headers["vary"] ?? "")
    .split(",")
    .map((token) => token.trim().toLowerCase())
  if (tokens.includes("origin") || tokens.includes("*")) return response
  const vary = response.headers["vary"]
  return HttpServerResponse.setHeader(response, "vary", vary ? `${vary}, Origin` : "Origin")
}

const refuseUncacheable = (response: HttpServerResponse.HttpServerResponse) => {
  const marked = withVaryOrigin(response)
  if (marked.headers["access-control-allow-methods"] === undefined) return marked
  return HttpServerResponse.setHeader(
    HttpServerResponse.setHeader(marked, "access-control-max-age", "0"),
    "cache-control",
    "no-store",
  )
}

export const corsVaryFix = HttpRouter.middleware(
  (effect) =>
    Effect.gen(function* () {
      const response = yield* effect
      const request = yield* HttpServerRequest.HttpServerRequest
      const allowOrigin = response.headers["access-control-allow-origin"]
      if (allowOrigin === "*") return response
      if (allowOrigin !== undefined) return withVaryOrigin(response)
      return echoOwnHost(request, response)
    }),
  { global: true },
)

const echoOwnHost = (request: HttpServerRequest.HttpServerRequest, response: HttpServerResponse.HttpServerResponse) => {
  const origin = request.headers["origin"]
  if (origin === undefined) return refuseUncacheable(response)
  if (!isAllowedRequestOrigin(origin, request.headers["host"], undefined)) return refuseUncacheable(response)
  return withVaryOrigin(HttpServerResponse.setHeader(response, "access-control-allow-origin", origin))
}
