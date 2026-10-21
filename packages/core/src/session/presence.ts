export * as SessionPresence from "./presence"

import { Context, Effect, Layer } from "effect"
import { SessionPresence as PresenceSchema } from "@novaclaw/schema/session-presence"
import { makeGlobalNode } from "../effect/app-node"
import { EventV2 } from "../event"
import { SessionPresenceState } from "./presence-state"
import type { SessionSchema } from "./schema"

export const Event = PresenceSchema.Event
export const { HEARTBEAT_SECONDS, VIEWER_TTL_SECONDS } = SessionPresenceState

export interface Interface {
  readonly report: (
    sessionID: SessionSchema.ID,
    input: SessionPresenceState.ReportInput,
  ) => Effect.Effect<PresenceSchema.Snapshot>
  readonly claim: (sessionID: SessionSchema.ID, viewerID: string) => Effect.Effect<PresenceSchema.Snapshot>
  readonly detach: (sessionID: SessionSchema.ID, viewerID: string) => Effect.Effect<PresenceSchema.Snapshot>
  readonly get: (sessionID: SessionSchema.ID) => Effect.Effect<PresenceSchema.Snapshot>
  readonly all: () => Effect.Effect<Readonly<Record<string, PresenceSchema.Snapshot>>>
}

export class Service extends Context.Service<Service, Interface>()("@novaclaw/v2/SessionPresence") {}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const events = yield* EventV2.Service
    const rooms = new Map<string, SessionPresenceState.Room>()

    const apply = Effect.fnUntraced(function* (
      sessionID: SessionSchema.ID,
      transition: (room: SessionPresenceState.Room, now: number) => SessionPresenceState.Room,
    ) {
      const now = Date.now()
      const before = SessionPresenceState.derive(rooms.get(sessionID) ?? SessionPresenceState.empty, now)
      const next = transition(rooms.get(sessionID) ?? SessionPresenceState.empty, now)
      if (SessionPresenceState.isEmpty(next)) rooms.delete(sessionID)
      else rooms.set(sessionID, next)
      const after = SessionPresenceState.derive(next, now)
      if (!SessionPresenceState.sameSnapshot(before, after)) {
        yield* events.publish(Event.Updated, { sessionID, presence: after })
      }
      return after
    })

    const report = Effect.fn("SessionPresence.report")(function* (
      sessionID: SessionSchema.ID,
      input: SessionPresenceState.ReportInput,
    ) {
      return yield* apply(sessionID, (room, now) => SessionPresenceState.report(room, input, now))
    })

    const claim = Effect.fn("SessionPresence.claim")(function* (sessionID: SessionSchema.ID, viewerID: string) {
      return yield* apply(sessionID, (room, now) => SessionPresenceState.claim(room, viewerID, now))
    })

    const detach = Effect.fn("SessionPresence.detach")(function* (sessionID: SessionSchema.ID, viewerID: string) {
      return yield* apply(sessionID, (room, now) => SessionPresenceState.detach(room, viewerID, now))
    })

    const get = Effect.fn("SessionPresence.get")(function* (sessionID: SessionSchema.ID) {
      return SessionPresenceState.derive(rooms.get(sessionID) ?? SessionPresenceState.empty, Date.now())
    })

    const all = Effect.fn("SessionPresence.all")(function* () {
      const now = Date.now()
      const out: Record<string, PresenceSchema.Snapshot> = {}
      for (const [sessionID, room] of [...rooms]) {
        const settled = SessionPresenceState.expire(room, now)
        if (SessionPresenceState.isEmpty(settled)) {
          rooms.delete(sessionID)
          continue
        }
        rooms.set(sessionID, settled)
        out[sessionID] = SessionPresenceState.derive(settled, now)
      }
      return out
    })

    return Service.of({ report, claim, detach, get, all })
  }),
)

export const defaultLayer = layer.pipe(Layer.provide(EventV2.defaultLayer))

export const node = makeGlobalNode({ service: Service, layer, deps: [EventV2.node] })
