import { EventV2 } from "@novaclaw/core/event"
import { NovaClawEvent } from "@novaclaw/protocol/groups/event"
import { EventManifest } from "@novaclaw/schema/event-manifest"
import { Log } from "@novaclaw/schema/log"
import { Effect, Schema, Stream } from "effect"
import { HttpServerResponse } from "effect/unstable/http"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import * as Sse from "effect/unstable/encoding/Sse"
import { EventApi, handlerLayer } from "../handler-api"

const subscriberCapacity = 256

const wireTypes = new Set<string>(["server.connected", ...EventManifest.ServerDefinitions.map((one) => one.type)])

const encode = Schema.encodeUnknownSync(NovaClawEvent)

function eventData(event: { readonly type: string }): Sse.Event | undefined {
  if (!wireTypes.has(event.type)) return undefined
  try {
    return { _tag: "Event", event: "message", id: undefined, data: JSON.stringify(encode(event)) }
  } catch {
    return undefined
  }
}

export const publicEventStream = (events: EventV2.Interface, capacity = subscriberCapacity) =>
  Effect.gen(function* () {
    const connected = { id: EventV2.ID.create(), type: "server.connected", data: {} }
    const reported = new Set<string>()
    const live = yield* EventV2.allBounded(events, capacity)
    return Stream.make(connected).pipe(
      Stream.concat(live),
      Stream.map((event) => ({ event, encoded: eventData(event) })),
      Stream.tap(({ event, encoded }) =>
        encoded !== undefined || reported.has(event.type)
          ? Effect.void
          : Effect.sync(() => reported.add(event.type)).pipe(
              Effect.andThen(Log.event("server.event.dropped", { "instance.event.type": event.type })),
            ),
      ),
      Stream.filter((one): one is typeof one & { encoded: Sse.Event } => one.encoded !== undefined),
      Stream.map((one) => one.encoded),
    )
  })

export const EventHandler = handlerLayer(
  HttpApiBuilder.group(EventApi, "server.event", (handlers) =>
    Effect.gen(function* () {
      const events = yield* EventV2.Service
      return handlers.handleRaw("event.subscribe", () =>
        Effect.gen(function* () {
          const output = Stream.unwrap(publicEventStream(events)).pipe(Stream.pipeThroughChannel(Sse.encode()))
          const heartbeat = Stream.tick("15 seconds").pipe(Stream.map(() => ": heartbeat\n\n"))
          return HttpServerResponse.stream(
            output.pipe(Stream.merge(heartbeat, { haltStrategy: "left" }), Stream.encodeText),
            {
              contentType: "text/event-stream",
              headers: {
                "Cache-Control": "no-cache, no-transform",
                "X-Accel-Buffering": "no",
                "X-Content-Type-Options": "nosniff",
              },
            },
          )
        }),
      )
    }),
  ),
)
