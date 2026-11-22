export * as DeviceLinkRegistry from "./device-link-registry"

import { randomUUID } from "node:crypto"
import { and, desc, eq, or, sql } from "drizzle-orm"
import { Context, Deferred, Duration, Effect, Layer, Option, Schema } from "effect"
import { Origin } from "@novaclaw/schema/prompt"
import { SessionMessageTable } from "../session/sql"
import { AUTOMATED_PREFIXES } from "../session/steer-provenance"
import { Database } from "../database/database"
import { makeGlobalNode } from "../effect/app-node"
import { DeviceLink } from "./device-link"
import { DeviceConsentTable } from "./device-link.sql"

export interface Consent {
  readonly key: string
  readonly id: string
  readonly label: string
  readonly platform: string
  readonly disabled: readonly DeviceLink.Capability[]
  readonly disclosed: boolean
  readonly connected: boolean
  readonly offered: readonly DeviceLink.Capability[]
  readonly seenAt: number
}

export interface Attached {
  readonly deviceID: string
  readonly receive: (text: string) => Effect.Effect<void>
  readonly tick: (now: number) => Effect.Effect<boolean>
  readonly detach: () => Effect.Effect<void>
}

export interface Interface extends DeviceLink.Interface {
  readonly attach: (
    hello: DeviceLink.Hello,
    send: (frame: DeviceLink.ServerFrame) => void,
  ) => Effect.Effect<Attached>
  readonly consents: () => Effect.Effect<ReadonlyArray<Consent>>
  readonly setConsent: (
    id: string,
    change: { readonly disabled?: readonly DeviceLink.Capability[]; readonly disclosed?: boolean },
  ) => Effect.Effect<Consent | undefined>
  readonly forget: (id: string) => Effect.Effect<boolean>
}

export class Service extends Context.Service<Service, Interface>()("@novaclaw/v2/DeviceLinkRegistry") {}

interface Connection {
  readonly token: string
  readonly id: string
  readonly key: string
  readonly label: string
  readonly platform: DeviceLink.Platform
  readonly offered: readonly DeviceLink.Capability[]
  readonly send: (frame: DeviceLink.ServerFrame) => void
  readonly pending: Map<string, Deferred.Deferred<DeviceLink.CallOutcome>>
  lastHeard: number
}

const capabilitiesIn = (value: unknown): DeviceLink.Capability[] =>
  Array.isArray(value) ? DeviceLink.CAPABILITIES.filter((capability) => value.includes(capability)) : []

const clip = (text: string | undefined, max: number) =>
  text === undefined ? "" : text.length > max ? `${text.slice(0, max)}\n… (cut at ${max} characters)` : text

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const { db } = yield* Database.Service
    const live = new Map<string, Connection>()

    const row = (key: string) =>
      db.select().from(DeviceConsentTable).where(eq(DeviceConsentTable.key, key)).get().pipe(Effect.orDie)

    const disabledFor = (key: string) =>
      row(key).pipe(Effect.map((found) => (found === undefined ? [] : capabilitiesIn(found.disabled))))

    const enabledOf = (connection: Connection) =>
      disabledFor(connection.key).pipe(
        Effect.map((disabled) => connection.offered.filter((capability) => !disabled.includes(capability))),
      )

    const devices = Effect.fn("DeviceLinkRegistry.devices")(function* () {
      const out: DeviceLink.Device[] = []
      for (const connection of live.values())
        out.push({
          id: connection.id,
          label: connection.label,
          platform: connection.platform,
          offered: connection.offered,
          enabled: yield* enabledOf(connection),
        })
      return out
    })

    const settle = (connection: Connection, id: string, outcome: DeviceLink.CallOutcome) =>
      Effect.gen(function* () {
        const waiting = connection.pending.get(id)
        if (waiting === undefined) return
        connection.pending.delete(id)
        yield* Deferred.succeed(waiting, outcome)
      })

    const drop = (connection: Connection) =>
      Effect.gen(function* () {
        if (live.get(connection.id)?.token === connection.token) live.delete(connection.id)
        for (const id of [...connection.pending.keys()])
          yield* settle(connection, id, { ok: false, error: `${connection.label} disconnected before it answered.` })
      })

    const consentOf = (found: typeof DeviceConsentTable.$inferSelect): Consent => {
      const id = DeviceLink.deviceID(found.key)
      const connection = live.get(id)
      return {
        key: found.key,
        id,
        label: found.label,
        platform: found.platform,
        disabled: capabilitiesIn(found.disabled),
        disclosed: found.disclosed_at !== null,
        connected: connection !== undefined,
        offered: connection?.offered ?? [],
        seenAt: found.time_seen,
      }
    }

    return Service.of({
      devices,

      call: Effect.fn("DeviceLinkRegistry.call")(function* (request: DeviceLink.CallRequest) {
        const chosen = DeviceLink.pick(yield* devices(), request.device, request.capability)
        if ("refused" in chosen) return { ok: false as const, error: chosen.refused }
        const connection = live.get(chosen.device.id)
        if (connection === undefined) return { ok: false as const, error: `${chosen.device.label} just disconnected.` }
        const timeoutMs = Math.max(
          1_000,
          Math.min(
            request.timeoutMs ??
              (request.capability === "upload" ? DeviceLink.UPLOAD_TIMEOUT_MS : DeviceLink.DEFAULT_TIMEOUT_MS),
            request.capability === "upload" ? DeviceLink.UPLOAD_TIMEOUT_MS : DeviceLink.MAX_TIMEOUT_MS,
          ),
        )
        const id = randomUUID()
        const waiting = yield* Deferred.make<DeviceLink.CallOutcome>()
        connection.pending.set(id, waiting)
        connection.send({
          type: "call",
          id,
          capability: request.capability,
          action: request.action,
          args: request.args,
          timeoutMs,
          agent: request.agent,
        })
        const answered = yield* Deferred.await(waiting).pipe(
          Effect.timeoutOption(Duration.millis(timeoutMs + 5_000)),
          Effect.onInterrupt(() =>
            Effect.sync(() => {
              connection.pending.delete(id)
              connection.send({ type: "cancel", id })
            }),
          ),
        )
        if (Option.isSome(answered)) return answered.value
        connection.pending.delete(id)
        connection.send({ type: "cancel", id })
        return {
          ok: false as const,
          error:
            request.capability === "upload"
              ? "Nobody picked a file on the device in time."
              : `${connection.label} did not answer within ${Math.round(timeoutMs / 1000)} s; the request was cancelled there.`,
        }
      }),

      attach: Effect.fn("DeviceLinkRegistry.attach")(function* (hello, send) {
        const now = Date.now()
        const id = DeviceLink.deviceID(hello.key)
        const offered = DeviceLink.CAPABILITIES.filter((capability) => hello.capabilities.includes(capability))
        const label = hello.label.trim() || `${hello.platform} device`
        const known = yield* row(hello.key)
        if (known === undefined)
          yield* db
            .insert(DeviceConsentTable)
            .values({
              key: hello.key,
              label,
              platform: hello.platform,
              disabled: [],
              disclosed_at: null,
              time_seen: now,
              time_updated: now,
            })
            .run()
            .pipe(Effect.orDie)
        else
          yield* db
            .update(DeviceConsentTable)
            .set({ label, platform: hello.platform, time_seen: now })
            .where(eq(DeviceConsentTable.key, hello.key))
            .run()
            .pipe(Effect.orDie)

        const previous = live.get(id)
        if (previous !== undefined) yield* drop(previous)
        const connection: Connection = {
          token: randomUUID(),
          id,
          key: hello.key,
          label,
          platform: hello.platform,
          offered,
          send,
          pending: new Map(),
          lastHeard: now,
        }
        live.set(id, connection)
        const disclosed = (yield* row(hello.key))?.disclosed_at
        send({
          type: "welcome",
          deviceID: id,
          enabled: yield* enabledOf(connection),
          disclose: disclosed === null || disclosed === undefined,
        })

        return {
          deviceID: id,
          receive: (text: string) =>
            Effect.gen(function* () {
              connection.lastHeard = Date.now()
              const frame = DeviceLink.decodeClientFrame(text)
              if (frame === undefined || frame.type !== "result") return
              yield* settle(
                connection,
                frame.id,
                frame.ok
                  ? {
                      ok: true,
                      output: clip(frame.output, DeviceLink.MAX_OUTPUT_BYTES),
                      ...(frame.name === undefined ? {} : { name: frame.name }),
                      ...(frame.data === undefined ? {} : { data: frame.data }),
                      ...(frame.exitCode === undefined ? {} : { exitCode: frame.exitCode }),
                    }
                  : { ok: false, error: clip(frame.error ?? "The device refused without a reason.", 4_000) },
              )
            }),
          tick: (at: number) =>
            Effect.gen(function* () {
              if (at - connection.lastHeard > DeviceLink.SILENCE_LIMIT_MS) {
                yield* drop(connection)
                return false
              }
              connection.send({ type: "ping" })
              return true
            }),
          detach: () => drop(connection),
        }
      }),

      consents: Effect.fn("DeviceLinkRegistry.consents")(function* () {
        const rows = yield* db.select().from(DeviceConsentTable).all().pipe(Effect.orDie)
        return rows.map(consentOf).toSorted((a, b) => b.seenAt - a.seenAt)
      }),

      setConsent: Effect.fn("DeviceLinkRegistry.setConsent")(function* (id, change) {
        const rows = yield* db.select().from(DeviceConsentTable).all().pipe(Effect.orDie)
        const found = rows.find((entry) => DeviceLink.deviceID(entry.key) === id)
        if (found === undefined) return undefined
        yield* db
          .update(DeviceConsentTable)
          .set({
            ...(change.disabled === undefined ? {} : { disabled: capabilitiesIn(change.disabled) }),
            ...(change.disclosed === undefined ? {} : { disclosed_at: change.disclosed ? Date.now() : null }),
            time_updated: Date.now(),
          })
          .where(eq(DeviceConsentTable.key, found.key))
          .run()
          .pipe(Effect.orDie)
        const connection = live.get(id)
        if (connection !== undefined) connection.send({ type: "consent", enabled: yield* enabledOf(connection) })
        const updated = yield* row(found.key)
        return updated === undefined ? undefined : consentOf(updated)
      }),

      forget: Effect.fn("DeviceLinkRegistry.forget")(function* (id) {
        const rows = yield* db.select().from(DeviceConsentTable).all().pipe(Effect.orDie)
        const found = rows.find((entry) => DeviceLink.deviceID(entry.key) === id)
        if (found === undefined) return false
        yield* db.delete(DeviceConsentTable).where(eq(DeviceConsentTable.key, found.key)).run().pipe(Effect.orDie)
        return true
      }),
    })
  }),
)

export const node = makeGlobalNode({ service: Service, layer, deps: [Database.node] })

const decodeOrigin = Schema.decodeUnknownOption(Origin)


export const turnOrigin = Effect.fn("DeviceLinkRegistry.turnOrigin")(function* (
  db: Database.Interface["db"],
  sessionID: string,
) {
  const harness = (prefix: string) =>
    sql`substr(coalesce(json_extract(${SessionMessageTable.data}, '$.text'), ''), 1, ${prefix.length}) <> ${prefix}`
  const latest = yield* db
    .select({ data: SessionMessageTable.data })
    .from(SessionMessageTable)
    .where(
      and(
        eq(SessionMessageTable.session_id, sessionID as never),
        eq(SessionMessageTable.type, "user"),
        or(
          sql`json_extract(${SessionMessageTable.data}, '$.origin') IS NOT NULL`,
          and(...AUTOMATED_PREFIXES.map(harness)),
        ),
      ),
    )
    .orderBy(desc(SessionMessageTable.seq))
    .limit(1)
    .get()
    .pipe(Effect.orDie)
  const origin = (latest?.data as { readonly origin?: unknown } | undefined)?.origin
  if (origin === undefined) return undefined
  const decoded = decodeOrigin(origin)
  return Option.isSome(decoded) ? decoded.value : ({ via: "swarm", from: "an origin this host cannot read" } as const)
})

export const guarded = (registry: DeviceLink.Interface, db: Database.Interface["db"]): DeviceLink.Interface => ({
  devices: registry.devices,
  call: (request) =>
    Effect.gen(function* () {
      const refusal = DeviceLink.refusalForOrigin(yield* turnOrigin(db, request.sessionID))
      if (refusal !== undefined) return { ok: false as const, error: refusal }
      return yield* registry.call(request)
    }),
})

export const bridgeLayer = Layer.effect(
  DeviceLink.Service,
  Effect.gen(function* () {
    const registry = yield* Service
    const { db } = yield* Database.Service
    return DeviceLink.Service.of(guarded(registry, db))
  }),
)

export const bridgeNode = makeGlobalNode({ service: DeviceLink.Service, layer: bridgeLayer, deps: [node, Database.node] })
