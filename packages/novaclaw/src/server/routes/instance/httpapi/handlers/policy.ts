import { InstanceState } from "@/effect/instance-state"
import { Location } from "@novaclaw/core/location"
import { LocationServiceMap } from "@novaclaw/core/location-services"
import { AbsolutePath } from "@novaclaw/core/schema"
import { ToolPolicyGate } from "@novaclaw/core/tool-policy-gate"
import { ServerLocationServiceMap } from "@/location-service-map"
import { Effect, Layer } from "effect"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import { InstanceHttpApi } from "../api"

export const policyHandlers = HttpApiBuilder.group(InstanceHttpApi, "policy", (handlers) =>
  Effect.gen(function* () {
    const locations = yield* LocationServiceMap.Service

    const list = Effect.fn("PolicyHttpApi.list")(function* () {
      const directory = (yield* InstanceState.context).directory
      return yield* Effect.gen(function* () {
        const gate = yield* ToolPolicyGate.Service
        const installed = yield* gate.list()
        return {
          installed,
          requested: [] as readonly string[],
          missing: [] as readonly string[],
          disabledButRequested: [] as readonly string[],
        }
      }).pipe(Effect.provide(locations.get(Location.Ref.make({ directory: AbsolutePath.make(directory) }))))
    }, Effect.orDie)

    return handlers.handle("list", list)
  }),
).pipe(Layer.provide(ServerLocationServiceMap.layer))
