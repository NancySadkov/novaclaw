import { Effect, Layer, Option } from "effect"
import { HttpServerRequest, HttpServerResponse } from "effect/unstable/http"
import { HttpApiMiddleware } from "effect/unstable/httpapi"
import { CommunityAdmission } from "@novaclaw/core/community/admission"
import { CommunityConsent } from "@novaclaw/core/community/consent"
import { Offline } from "@novaclaw/core/offline"

export class PeerDoor extends HttpApiMiddleware.Service<PeerDoor>()("@novaclaw/CommunityPeerDoor") {}

export const MAX_PEER_REQUEST_BYTES = 256 * 1024

const BODY_METHODS = new Set(["POST", "PUT", "PATCH"])

export const refusesBody = (method: string, contentLength: string | undefined): boolean => {
  if (!BODY_METHODS.has(method)) return false
  const declared = Number(contentLength)
  return !Number.isFinite(declared) || declared > MAX_PEER_REQUEST_BYTES
}

export const peerDoorLayer = Layer.succeed(PeerDoor)(
  PeerDoor.of((handler) =>
    Effect.gen(function* () {
      if (Offline.currentPolicy().enabled) return HttpServerResponse.text("Airgapped", { status: 503 })
      if (!CommunityConsent.participates(CommunityConsent.currentGate()))
        return HttpServerResponse.text("Community not enabled on this instance", { status: 503 })
      const request = yield* HttpServerRequest.HttpServerRequest
      if (refusesBody(request.method, request.headers["content-length"]))
        return HttpServerResponse.text("Payload Too Large", { status: 413 })

      const source = Option.getOrElse(request.remoteAddress ?? Option.none(), () => "unknown")
      const state = CommunityAdmission.current()
      const refusal = CommunityAdmission.admit(state, source, Date.now())
      if (refusal !== undefined)
        return HttpServerResponse.text(refusal === "busy" ? "Too many requests in flight" : "Too many requests", {
          status: 429,
          headers: { "retry-after": "60" },
        })
      return yield* handler.pipe(Effect.ensuring(Effect.sync(() => CommunityAdmission.release(state))))
    }),
  ),
)
