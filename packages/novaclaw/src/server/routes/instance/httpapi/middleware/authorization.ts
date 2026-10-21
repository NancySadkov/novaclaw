import { ServerAuth } from "@/server/auth"
import { Effect, Encoding, Layer, Redacted } from "effect"
import { HttpEffect, HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/unstable/http"
import { HttpApiError, HttpApiMiddleware } from "effect/unstable/httpapi"
import { isPublicUIPath } from "@/server/shared/public-ui"
import { ServerAuth as V2ServerAuth } from "@novaclaw/server/auth"
import { authorizationLayer as unconfiguredServerAuthorizationLayer } from "@novaclaw/server/middleware/authorization"
import { SettingsConfigStore } from "@novaclaw/core/settings-config-store"
export { Authorization as ServerAuthorization } from "@novaclaw/server/middleware/authorization"

export const AUTH_TOKEN_QUERY = "auth_token"
const UNAUTHORIZED = 401
const WWW_AUTHENTICATE = 'Basic realm="Secure Area"'

const LAUNCH_DEFAULT_PROBE_PATHS = new Set(["/global/health"])

export function acceptsLaunchDefaultProbe(method: string, pathname: string) {
  return method === "GET" && LAUNCH_DEFAULT_PROBE_PATHS.has(pathname)
}

export class Authorization extends HttpApiMiddleware.Service<Authorization>()(
  "@novaclaw/ExperimentalHttpApiAuthorization",
  {
    error: HttpApiError.UnauthorizedNoContent,
  },
) {}

function emptyCredential() {
  return {
    username: "",
    password: Redacted.make(""),
  }
}

function validateCredential<A, E, R>(
  effect: Effect.Effect<A, E, R>,
  credential: ServerAuth.DecodedCredentials,
  config: ServerAuth.Info,
) {
  return Effect.gen(function* () {
    if (!ServerAuth.required(config)) return yield* effect
    if (!ServerAuth.authorized(credential, config)) {
      yield* HttpEffect.appendPreResponseHandler((_request, response) =>
        Effect.succeed(HttpServerResponse.setHeader(response, "www-authenticate", WWW_AUTHENTICATE)),
      )
      return yield* new HttpApiError.Unauthorized({})
    }
    return yield* effect
  })
}

function decodeCredential(input: string) {
  return Effect.fromResult(Encoding.decodeBase64String(input)).pipe(
    Effect.match({
      onFailure: emptyCredential,
      onSuccess: (header) => {
        const separator = header.indexOf(":")
        if (separator === -1) return emptyCredential()
        return {
          username: header.slice(0, separator),
          password: Redacted.make(header.slice(separator + 1)),
        }
      },
    }),
  )
}

function credentialFromHeader(request: HttpServerRequest.HttpServerRequest) {
  const match = /^Basic\s+(.+)$/i.exec(request.headers.authorization ?? "")
  if (match) return decodeCredential(match[1])
  return Effect.succeed(emptyCredential())
}

function credentialFromNavigation(url: URL, request: HttpServerRequest.HttpServerRequest) {
  const token = url.searchParams.get(AUTH_TOKEN_QUERY)
  if (token) return decodeCredential(token)
  return credentialFromHeader(request)
}

function validateRawCredential<A, E, R>(
  effect: Effect.Effect<A, E, R>,
  credential: ServerAuth.DecodedCredentials,
  config: ServerAuth.Info,
) {
  if (!ServerAuth.required(config)) return effect
  if (!ServerAuth.authorized(credential, config))
    return Effect.succeed(
      HttpServerResponse.empty({
        status: UNAUTHORIZED,
        headers: { "www-authenticate": WWW_AUTHENTICATE },
      }),
    )
  return effect
}

export const authorizationRouterMiddleware = HttpRouter.middleware()(
  Effect.gen(function* () {
    const envConfig = yield* ServerAuth.Config
    const settings = yield* SettingsConfigStore.Service

    return (effect) =>
      Effect.gen(function* () {
        const config = ServerAuth.effective(envConfig, yield* settings.serverPassword())
        if (!ServerAuth.required(config)) return yield* effect
        const request = yield* HttpServerRequest.HttpServerRequest
        const url = new URL(request.url, "http://localhost")
        if (isPublicUIPath(request.method, url.pathname)) return yield* effect
        const credential = yield* credentialFromNavigation(url, request)
        if (acceptsLaunchDefaultProbe(request.method, url.pathname) && ServerAuth.authorized(credential, envConfig))
          return yield* effect
        return yield* validateRawCredential(effect, credential, config)
      })
  }),
)

export const authorizationLayer = Layer.effect(
  Authorization,
  Effect.gen(function* () {
    const envConfig = yield* ServerAuth.Config
    const settings = yield* SettingsConfigStore.Service
    return Authorization.of((effect) =>
      Effect.gen(function* () {
        const config = ServerAuth.effective(envConfig, yield* settings.serverPassword())
        if (!ServerAuth.required(config)) return yield* effect
        const request = yield* HttpServerRequest.HttpServerRequest
        const url = new URL(request.url, "http://localhost")
        const credential = yield* credentialFromHeader(request)
        if (acceptsLaunchDefaultProbe(request.method, url.pathname) && ServerAuth.authorized(credential, envConfig))
          return yield* effect
        return yield* validateCredential(effect, credential, config)
      }),
    )
  }),
)

export const serverAuthorizationLayer = unconfiguredServerAuthorizationLayer.pipe(
  Layer.provide(V2ServerAuth.Config.defaultLayer),
)
