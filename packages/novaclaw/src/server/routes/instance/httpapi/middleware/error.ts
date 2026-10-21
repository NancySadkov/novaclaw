import { NamedError } from "@novaclaw/core/util/error"
import { ConfigError } from "@novaclaw/core/config/error"
import { Cause, Effect } from "effect"
import { HttpRouter, HttpServerError, HttpServerRespondable, HttpServerResponse } from "effect/unstable/http"
import { Log } from "@novaclaw/schema/log"

export const errorLayer = HttpRouter.middleware<{ handles: unknown }>()((effect) =>
  effect.pipe(
    Effect.catchCause((cause) => {
      const defect = cause.reasons.filter(Cause.isDieReason).find((reason) => {
        if (HttpServerResponse.isHttpServerResponse(reason.defect)) return false
        if (HttpServerError.isHttpServerError(reason.defect)) return false
        if (HttpServerRespondable.isRespondable(reason.defect)) return false
        return true
      })
      if (!defect) return Effect.failCause(cause)

      const error = defect.defect
      if (
        ConfigError.JsonError.isInstance(error) ||
        ConfigError.InvalidError.isInstance(error) ||
        ConfigError.FrontmatterError.isInstance(error) ||
        ConfigError.DirectoryTypoError.isInstance(error)
      ) {
        return Effect.succeed(HttpServerResponse.jsonUnsafe(error.toObject(), { status: 400 }))
      }

      const ref = `err_${crypto.randomUUID().slice(0, 8)}`

      console.error(`[novaclaw] internal error ${ref}:`, error, Cause.pretty(cause))

      return Log.event("server.request.fail", {
        ref,
        "server.error": Log.fault(error),
        "server.cause": Log.fault(cause),
      }).pipe(
        Effect.as(
          HttpServerResponse.jsonUnsafe(
            new NamedError.Unknown({
              message: NamedError.internalMessage(ref, safeDetail(error)),
              ref,
            }).toObject(),
            { status: 500 },
          ),
        ),
      )
    }),
  ),
).layer

function safeDetail(error: unknown) {
  if (typeof error !== "object" || error === null) return
  const value = error as Record<string, unknown>
  if (value._tag !== "AuthError" && value.name !== "AuthError") return
  if (value.message !== "Failed to decrypt auth data") return
  return "NovaClaw could not read the saved provider sign-in because its local encryption key did not match."
}
