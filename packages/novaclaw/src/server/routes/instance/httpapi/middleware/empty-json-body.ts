import { Effect } from "effect"
import { HttpRouter, HttpServerRequest } from "effect/unstable/http"

const JSON_CONTENT_TYPE = /^\s*application\/(?:[^;\s]+\+)?json\s*(?:;|$)/i
const BODY_METHODS = new Set(["POST", "PUT", "PATCH"])

export const emptyJsonBodyLayer = HttpRouter.middleware<{ handles: unknown }>()((effect) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    if (
      !BODY_METHODS.has(request.method) ||
      request.headers["content-length"] !== "0" ||
      !JSON_CONTENT_TYPE.test(request.headers["content-type"] ?? "")
    )
      return yield* effect

    const patched = new Proxy(request, {
      get(target, prop) {
        if (prop === "text") return Effect.succeed("{}")
        const value = Reflect.get(target, prop, target)
        return typeof value === "function" ? value.bind(target) : value
      },
    })
    return yield* Effect.provideService(effect, HttpServerRequest.HttpServerRequest, patched)
  }),
).layer
