import { NodeHttpServer } from "@effect/platform-node"
import { describe, expect, test } from "bun:test"
import { Effect, Layer, Option, Schema } from "effect"
import { HttpClient, HttpClientRequest, HttpRouter } from "effect/unstable/http"
import { HttpApi, HttpApiBuilder, HttpApiEndpoint, HttpApiError, HttpApiGroup } from "effect/unstable/httpapi"
import { ServerAuth } from "../../src/server/auth"
import { ServerAuth as V2ServerAuth } from "@novaclaw/server/auth"
import { SettingsConfigStore } from "@novaclaw/core/settings-config-store"
import { authorizationLayer as serverAuthorizationLayer } from "@novaclaw/server/middleware/authorization"
import {
  acceptsLaunchDefaultProbe,
  Authorization,
  authorizationLayer,
  ServerAuthorization,
} from "../../src/server/routes/instance/httpapi/middleware/authorization"
import { testEffect } from "../lib/effect"

const Api = HttpApi.make("test-authorization").add(
  HttpApiGroup.make("test")
    .add(
      HttpApiEndpoint.get("probe", "/probe", {
        success: Schema.String,
      }),
      HttpApiEndpoint.get("missing", "/missing", {
        success: Schema.String,
        error: HttpApiError.NotFound,
      }),
    )
    .middleware(Authorization),
)

const ServerApi = HttpApi.make("test-server-authorization").add(
  HttpApiGroup.make("test.v2")
    .add(
      HttpApiEndpoint.get("probe", "/api/probe", {
        success: Schema.String,
      }),
    )
    .middleware(ServerAuthorization),
)

const handlers = HttpApiBuilder.group(Api, "test", (handlers) =>
  handlers
    .handle("probe", () => Effect.succeed("ok"))
    .handle("missing", () => Effect.fail(new HttpApiError.NotFound({}))),
)

const serverHandlers = HttpApiBuilder.group(ServerApi, "test.v2", (handlers) =>
  handlers.handle("probe", () => Effect.succeed("ok")),
)

const apiLayer = HttpRouter.serve(
  HttpApiBuilder.layer(Api).pipe(Layer.provide(handlers), Layer.provide(authorizationLayer)),
  { disableListenLog: true, disableLogger: true },
).pipe(Layer.provideMerge(NodeHttpServer.layerTest))

const v2ApiLayer = HttpRouter.serve(
  HttpApiBuilder.layer(ServerApi).pipe(Layer.provide(serverHandlers), Layer.provide(serverAuthorizationLayer)),
  { disableListenLog: true, disableLogger: true },
).pipe(Layer.provideMerge(NodeHttpServer.layerTest))

const noAuthLayer = ServerAuth.Config.layer({ password: Option.none(), username: "novaclaw" })
const secretLayer = ServerAuth.Config.layer({ password: Option.some("secret"), username: "novaclaw" })
const kitSecretLayer = ServerAuth.Config.layer({ password: Option.some("secret"), username: "kit" })
const v2SecretLayer = V2ServerAuth.Config.layer({ password: Option.some("secret"), username: "novaclaw" })
const noStoredTokenLayer = Layer.succeed(
  SettingsConfigStore.Service,
  SettingsConfigStore.Service.of({
    all: () => Effect.succeed({}),
    get: () => Effect.succeed(undefined),
    serverPassword: () => Effect.succeed(undefined),
    set: () => Effect.void,
    update: () => Effect.void,
    remove: () => Effect.void,
    unreadable: () => Effect.succeed([]),
    isEmpty: () => Effect.succeed(true),
  }),
)

const it = testEffect(apiLayer.pipe(Layer.provide(noAuthLayer), Layer.provide(noStoredTokenLayer)))
const itSecret = testEffect(apiLayer.pipe(Layer.provide(secretLayer), Layer.provide(noStoredTokenLayer)))
const itKitSecret = testEffect(apiLayer.pipe(Layer.provide(kitSecretLayer), Layer.provide(noStoredTokenLayer)))
const itV2Secret = testEffect(v2ApiLayer.pipe(Layer.provide(v2SecretLayer), Layer.provide(noStoredTokenLayer)))

const basic = (username: string, password: string) => ServerAuth.header({ username, password }) ?? ""

const token = (username: string, password: string) => Buffer.from(`${username}:${password}`).toString("base64")

test("launcher defaults are confined to the read-only supervisor probe", () => {
  expect(acceptsLaunchDefaultProbe("GET", "/global/health")).toBe(true)
  expect(acceptsLaunchDefaultProbe("GET", "/shell/offline")).toBe(false)
  expect(acceptsLaunchDefaultProbe("PATCH", "/global/health")).toBe(false)
  expect(acceptsLaunchDefaultProbe("GET", "/global/config")).toBe(false)
  expect(acceptsLaunchDefaultProbe("GET", "/api/session")).toBe(false)
})

const getProbe = (headers?: Record<string, string>) =>
  HttpClientRequest.get("/probe").pipe(
    headers ? HttpClientRequest.setHeaders(headers) : (request) => request,
    HttpClient.execute,
  )

describe("HttpApi authorization middleware", () => {
  it.live("allows requests when server password is not configured", () =>
    Effect.gen(function* () {
      const response = yield* getProbe()

      expect(response.status).toBe(200)
      expect(yield* response.json).toBe("ok")
    }),
  )

  itSecret.live("requires configured password for basic auth", () =>
    Effect.gen(function* () {
      const [missing, badPassword, good] = yield* Effect.all(
        [
          getProbe(),
          getProbe({ authorization: basic("novaclaw", "wrong") }),
          getProbe({ authorization: basic("novaclaw", "secret") }),
        ],
        { concurrency: "unbounded" },
      )

      expect(missing.status).toBe(401)
      expect(missing.headers["www-authenticate"] ?? "").toContain("Basic")
      expect(badPassword.status).toBe(401)
      expect(badPassword.headers["www-authenticate"] ?? "").toContain("Basic")
      expect(good.status).toBe(200)
    }),
  )

  itKitSecret.live("respects configured basic auth username", () =>
    Effect.gen(function* () {
      const [defaultUser, configuredUser] = yield* Effect.all(
        [getProbe({ authorization: basic("novaclaw", "secret") }), getProbe({ authorization: basic("kit", "secret") })],
        { concurrency: "unbounded" },
      )

      expect(defaultUser.status).toBe(401)
      expect(configuredUser.status).toBe(200)
    }),
  )

  itSecret.live("ignores an auth token query parameter, well-formed or not", () =>
    Effect.gen(function* () {
      const [valid, malformed] = yield* Effect.all(
        [
          HttpClient.get(`/probe?auth_token=${encodeURIComponent(token("novaclaw", "secret"))}`),
          HttpClient.get("/probe?auth_token=not-base64"),
        ],
        { concurrency: "unbounded" },
      )

      expect(valid.status).toBe(401)
      expect(malformed.status).toBe(401)
    }),
  )

  itSecret.live("preserves handler errors when basic auth succeeds", () =>
    Effect.gen(function* () {
      const response = yield* HttpClientRequest.get("/missing").pipe(
        HttpClientRequest.setHeader("authorization", basic("novaclaw", "secret")),
        HttpClient.execute,
      )

      expect(response.status).toBe(404)
    }),
  )

  itV2Secret.live("returns bodyful v2 unauthorized errors", () =>
    Effect.gen(function* () {
      const response = yield* HttpClient.get("/api/probe")
      const body = yield* response.json

      expect(response.status).toBe(401)
      expect(response.headers["www-authenticate"] ?? "").toContain("Basic")
      expect(body).toEqual({ _tag: "UnauthorizedError", message: "Authentication required" })
    }),
  )
})
