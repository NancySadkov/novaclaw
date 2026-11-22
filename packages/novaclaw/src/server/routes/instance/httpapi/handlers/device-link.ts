import { DeviceLink } from "@novaclaw/core/device-link/device-link"
import { DeviceLinkRegistry } from "@novaclaw/core/device-link/device-link-registry"
import { Ticket } from "@novaclaw/core/ticket"
import { TICKET_QUERY } from "@novaclaw/schema/ticket"
import { Deferred, Effect, Schedule } from "effect"
import { HttpServerResponse } from "effect/unstable/http"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import * as Socket from "effect/unstable/socket/Socket"
import { InstanceHttpApi } from "../api"
import { InvalidRequestError } from "../errors"

const entryOf = (consent: DeviceLinkRegistry.Consent) => ({
  id: consent.id,
  label: consent.label,
  platform: consent.platform,
  connected: consent.connected,
  offered: [...consent.offered],
  disabled: [...consent.disabled],
  disclosed: consent.disclosed,
  seenAt: consent.seenAt,
})

const SCOPE = { kind: "device.connect" } as const

export const deviceLinkHandlers = HttpApiBuilder.group(InstanceHttpApi, "deviceLink", (handlers) =>
  Effect.gen(function* () {
    const registry = yield* DeviceLinkRegistry.Service
    const tickets = yield* Ticket.Service
    return handlers
      .handle(
        "deviceList",
        Effect.fn("DeviceLinkHttpApi.list")(function* () {
          return (yield* registry.consents()).map(entryOf)
        }),
      )
      .handle(
        "deviceConsent",
        Effect.fn("DeviceLinkHttpApi.consent")(function* (ctx) {
          const updated = yield* registry.setConsent(ctx.params.deviceID, ctx.payload)
          if (updated === undefined)
            return yield* new InvalidRequestError({ message: `No device ${ctx.params.deviceID} has connected here.` })
          return entryOf(updated)
        }),
      )
      .handle(
        "deviceForget",
        Effect.fn("DeviceLinkHttpApi.forget")(function* (ctx) {
          return yield* registry.forget(ctx.params.deviceID)
        }),
      )
      .handle(
        "deviceConnectToken",
        Effect.fn("DeviceLinkHttpApi.token")(function* () {
          return yield* tickets.issue(SCOPE)
        }),
      )
  }),
)

export const deviceSocketHandlers = HttpApiBuilder.group(InstanceHttpApi, "deviceSocket", (handlers) =>
  Effect.gen(function* () {
    const registry = yield* DeviceLinkRegistry.Service
    const tickets = yield* Ticket.Service
    return handlers.handleRaw(
      "deviceConnect",
      Effect.fn("DeviceLinkHttpApi.connect")(function* (ctx) {
        const url = new URL(ctx.request.url, "http://localhost")
        const ticket = url.searchParams.get(TICKET_QUERY)
        if (!ticket || !(yield* tickets.consume(SCOPE, ticket))) return HttpServerResponse.empty({ status: 403 })

        const socket = yield* Effect.orDie(ctx.request.upgrade)
        const write = yield* socket.writer
        const outbox: string[] = []
        const wake = { signal: yield* Deferred.make<void>() }
        const send = (frame: DeviceLink.ServerFrame) => {
          outbox.push(JSON.stringify(frame))
          Deferred.doneUnsafe(wake.signal, Effect.void)
        }
        const attached = { current: undefined as DeviceLinkRegistry.Attached | undefined }
        const closed = yield* Deferred.make<void>()

        const drain = Effect.gen(function* () {
          while (true) {
            yield* Effect.raceFirst(Deferred.await(wake.signal), Deferred.await(closed))
            if (yield* Deferred.isDone(closed)) return
            wake.signal = yield* Deferred.make<void>()
            while (outbox.length > 0) {
              const frame = outbox.shift()!
              const written = yield* write(frame).pipe(
                Effect.as(true),
                Effect.timeout("10 seconds"),
                Effect.catch(() => Effect.succeed(false)),
              )
              if (!written) return
            }
          }
        })

        const heartbeat = Effect.gen(function* () {
          const current = attached.current
          if (current === undefined) return
          if (!(yield* current.tick(Date.now()))) yield* Deferred.succeed(closed, undefined)
        }).pipe(Effect.repeat(Schedule.spaced(`${DeviceLink.PING_INTERVAL_MS} millis`)))

        const receive = socket.runRaw((message) =>
          Effect.gen(function* () {
            const text = typeof message === "string" ? message : new TextDecoder().decode(message)
            if (attached.current !== undefined) return yield* attached.current.receive(text)
            const frame = DeviceLink.decodeClientFrame(text)
            if (frame === undefined || frame.type !== "hello") {
              yield* write(new Socket.CloseEvent(4400, "the first frame must be hello")).pipe(Effect.ignore)
              return yield* Deferred.succeed(closed, undefined)
            }
            attached.current = yield* registry.attach(frame, send)
          }),
        )

        yield* Effect.raceFirst(
          Effect.raceFirst(receive.pipe(Effect.ignore), Deferred.await(closed)),
          Effect.raceFirst(drain, heartbeat.pipe(Effect.ignore)),
        ).pipe(
          Effect.ensuring(Effect.suspend(() => attached.current?.detach() ?? Effect.void)),
          Effect.ensuring(Deferred.succeed(closed, undefined)),
          Effect.orDie,
        )
        return HttpServerResponse.empty()
      }),
    )
  }),
)
