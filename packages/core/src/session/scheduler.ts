export * as SessionScheduler from "./scheduler"

import { Context, Deferred, Effect, Layer } from "effect"
import type { ConfigDevice } from "../config/device"
import { SettingsConfigStore } from "../settings-config-store"
import { seatReason, type SeatReason } from "./scheduler-seat"
import { makeGlobalNode } from "../effect/app-node"

export const MAX_BATCH = 4
export const SLICE_REPOKE_MS = 250

export { DEFAULT_MIN_RUN_MS } from "@novaclaw/schema/scheduler"
import { DEFAULT_MIN_RUN_MS } from "@novaclaw/schema/scheduler"

export type SessionClass = "interactive-focused" | "interactive" | "sub-agent" | "goal-oriented" | "cron"

export const isInteractive = (sessionClass: SessionClass) =>
  sessionClass === "interactive" || sessionClass === "interactive-focused"

export const isFocused = (sessionClass: SessionClass) => sessionClass === "interactive-focused"

export const hasHumanViewer = (presence: { readonly viewers: readonly { readonly kind: string }[] }) =>
  presence.viewers.some((viewer) => viewer.kind === "human")

export const hasForegroundPriority = (
  agent: string | undefined,
  presence: { readonly viewers: readonly { readonly kind: string }[] },
) => agent === "nova" || hasHumanViewer(presence)

export const focusClass = (sessionClass: SessionClass, focused: boolean): SessionClass =>
  focused ? "interactive-focused" : sessionClass === "interactive-focused" ? "interactive" : sessionClass

export function classForSessionType(type: string | undefined): SessionClass {
  switch (type) {
    case "sub-agent":
      return "sub-agent"
    case "goal-oriented":
      return "goal-oriented"
    default:
      return "interactive"
  }
}

export interface AdmitInput {
  readonly sessionID: string
  readonly deviceKey: string
  readonly sessionClass: SessionClass
  readonly priority?: number
  readonly background?: boolean
  readonly concurrency?: number
  readonly minRunMs?: number
  readonly sliceMs?: number
  readonly locality?: ConfigDevice.Locality
  readonly ephemeral?: boolean
}

export interface ReleaseInput {
  readonly sessionID: string
  readonly deviceKey: string
  readonly midTurn?: boolean
  readonly idle?: boolean
}

export interface ReportInput extends ReleaseInput {
  readonly costTokens: number
  readonly prefillMs?: number
}

export type Admission = "held" | "granted"

export interface SeatDevice {
  readonly key: string
  readonly concurrency?: number | undefined
  readonly minRunMs?: number | undefined
  readonly locality?: ConfigDevice.Locality | undefined
}

export interface SeatTurn {
  readonly type?: string | undefined
  readonly priority?: number | undefined
  readonly sliceMs?: number | undefined
  readonly background?: boolean | undefined
}

export const seat = (sessionID: string, device: SeatDevice, turn: SeatTurn = {}): AdmitInput => ({
  sessionID,
  deviceKey: device.key,
  sessionClass: classForSessionType(turn.type),
  ...(turn.background === true ? { background: true } : {}),
  ...(turn.priority !== undefined && turn.priority > 0 ? { priority: turn.priority } : {}),
  ...(device.concurrency === undefined ? {} : { concurrency: device.concurrency }),
  ...(device.minRunMs === undefined ? {} : { minRunMs: device.minRunMs }),
  ...(turn.sliceMs === undefined ? {} : { sliceMs: turn.sliceMs }),
  ...(device.locality === undefined ? {} : { locality: device.locality }),
})

export interface DeviceSnapshot {
  readonly deviceKey: string
  readonly concurrency: number
  readonly minRunMs: number
  readonly locality?: ConfigDevice.Locality
  readonly inFlightInteractive: readonly string[]
  readonly inFlightBatch: readonly string[]
  readonly inFlightMidTurn: readonly string[]
  readonly waiting: readonly string[]
  readonly inFlightHoldMs: Readonly<Record<string, number>>
  readonly queue: readonly string[]
}

export interface Interface {
  readonly admit: (input: AdmitInput) => Effect.Effect<Admission>
  readonly release: (input: ReleaseInput) => Effect.Effect<void>
  readonly awaitRevocation: (input: ReleaseInput) => Effect.Effect<boolean>
  readonly sliceHeld: (input: ReleaseInput) => Effect.Effect<boolean>
  readonly syncDevices: (entries: Readonly<Record<string, { readonly concurrency?: number }>>) => Effect.Effect<void>
  readonly refreshDevices: () => Effect.Effect<void>
  readonly report: (input: ReportInput) => Effect.Effect<void>
  readonly evict: (sessionID: string, reason?: SeatReason) => Effect.Effect<void>
  readonly retain: (sessionID: string) => Effect.Effect<void>
  readonly snapshot: () => Effect.Effect<readonly DeviceSnapshot[]>
}

export class Service extends Context.Service<Service, Interface>()("@novaclaw/v2/SessionScheduler") {}

type Kind = "interactive" | "batch"

interface Waiter {
  readonly deferred: Deferred.Deferred<void>
  readonly kind: Kind
}

interface DeviceState {
  readonly holders: Map<string, Kind>
  readonly settling: Set<string>
  readonly ephemeral: Set<string>
  readonly waiters: Map<string, Waiter>
  order: string[]
  readonly holdSince: Map<string, number>
  readonly chargedMs: Map<string, number>
  readonly sessionSliceMs: Map<string, number>
  readonly prefillHeldMs: Map<string, number>
  readonly revocations: Map<string, Deferred.Deferred<boolean>>
  concurrency: number
  sliceMs: number
  locality?: ConfigDevice.Locality
  sliceWake?: ReturnType<typeof setTimeout>
}

const disabled = () => {
  const value = process.env.NOVACLAW_DISABLE_SCHEDULER?.toLowerCase()
  return value === "1" || value === "true"
}

export const bookKey = (deviceKey: string, sessionID: string): string => `${deviceKey}|${sessionID}`

export interface Options {
  readonly now?: () => number
  readonly restored?: Readonly<Record<string, number>>
  readonly onBook?: (book: Readonly<Record<string, number>>) => void
}

export interface Made extends Interface {
  readonly book: () => Readonly<Record<string, number>>
}

export const make = (options?: Options): Made => {
  const devices = new Map<string, DeviceState>()
  const configuredConcurrency = new Map<string, number>()
  const now = options?.now ?? (() => Date.now())

  const book = (): Record<string, number> => {
    const entries: Record<string, number> = {}
    for (const [deviceKey, device] of devices)
      for (const [sessionID, charged] of device.chargedMs) if (charged > 0) entries[bookKey(deviceKey, sessionID)] = charged
    return entries
  }
  const notifyBook = () => options?.onBook?.(book())

  const deviceFor = (key: string): DeviceState => {
    const existing = devices.get(key)
    if (existing) return existing
    const created: DeviceState = {
      holders: new Map(),
      settling: new Set(),
      ephemeral: new Set(),
      waiters: new Map(),
      order: [],
      holdSince: new Map(),
      chargedMs: new Map(),
      sessionSliceMs: new Map(),
      prefillHeldMs: new Map(),
      revocations: new Map(),
      concurrency: configuredConcurrency.get(key) ?? MAX_BATCH,
      sliceMs: 0,
    }
    devices.set(key, created)
    return created
  }

  for (const [key, charged] of Object.entries(options?.restored ?? {})) {
    if (!Number.isFinite(charged) || charged <= 0) continue
    const separator = key.indexOf("|")
    if (separator <= 0 || separator === key.length - 1) continue
    deviceFor(key.slice(0, separator)).chargedMs.set(key.slice(separator + 1), charged)
  }

  const chargedSoFar = (device: DeviceState, sessionID: string, at: number): number => {
    const accumulated = device.chargedMs.get(sessionID) ?? 0
    const since = device.holdSince.get(sessionID)
    if (since === undefined) return accumulated
    return accumulated + Math.max(0, at - since - (device.prefillHeldMs.get(sessionID) ?? 0))
  }

  const sliceOf = (device: DeviceState, sessionID: string): number =>
    device.sessionSliceMs.get(sessionID) ?? device.sliceMs

  const withinSlice = (device: DeviceState, sessionID: string): boolean => {
    const slice = sliceOf(device, sessionID)
    if (slice <= 0) return false
    if (device.chargedMs.get(sessionID) === undefined && device.holdSince.get(sessionID) === undefined) return false
    return chargedSoFar(device, sessionID, now()) < slice
  }

  const sliceDeadline = (device: DeviceState, sessionID: string): number | undefined => {
    const since = device.holdSince.get(sessionID)
    if (since === undefined) return undefined
    if (sliceOf(device, sessionID) <= 0) return undefined
    const remaining = sliceOf(device, sessionID) - (device.chargedMs.get(sessionID) ?? 0)
    return since + (device.prefillHeldMs.get(sessionID) ?? 0) + remaining
  }

  const stamp = (device: DeviceState, sessionID: string) => {
    const running = device.holdSince.get(sessionID)
    if (running !== undefined) device.chargedMs.set(sessionID, chargedSoFar(device, sessionID, now()))
    else if (!withinSlice(device, sessionID)) device.chargedMs.set(sessionID, 0)
    device.holdSince.set(sessionID, now())
    device.prefillHeldMs.delete(sessionID)
    return sliceDeadline(device, sessionID)
  }

  const holdersOfKind = (device: DeviceState, kind: Kind): string[] =>
    [...device.holders].filter(([, held]) => held === kind).map(([id]) => id)

  const handOverSeat = (device: DeviceState, sessionID: string, reason: string) => {
    seatReason(reason)
    device.holders.delete(sessionID)
    device.settling.delete(sessionID)
    device.ephemeral.delete(sessionID)
  }

  const generatingInteractive = (device: DeviceState): boolean =>
    holdersOfKind(device, "interactive").some((id) => !device.settling.has(id))

  const grant = (device: DeviceState, sessionID: string, kind: Kind) => {
    stamp(device, sessionID)
    device.holders.set(sessionID, kind)
    const waiter = device.waiters.get(sessionID)
    if (waiter !== undefined) {
      device.waiters.delete(sessionID)
      device.order = device.order.filter((id) => id !== sessionID)
      Deferred.doneUnsafe(waiter.deferred, Effect.void)
    }
    armSliceWake(device)
  }

  const clearSliceWake = (device: DeviceState) => {
    if (device.sliceWake !== undefined) clearTimeout(device.sliceWake)
    device.sliceWake = undefined
  }

  const drain = (device: DeviceState) => {
    while (device.holders.size < device.concurrency && device.order.length > 0) {
      const id = device.order[0]!
      const waiter = device.waiters.get(id)
      if (waiter === undefined) {
        device.order.shift()
        continue
      }
      if (waiter.kind !== "interactive" && generatingInteractive(device)) break
      grant(device, id, waiter.kind)
    }
    if (device.holders.size === 0 && device.order.length === 0) clearSliceWake(device)
    else armSliceWake(device)
  }

  const expireSlices = (device: DeviceState) => {
    // A lapsed slice only has one thing to hand the device to: a waiter. With none, the holder is
    // alone on the device, so yielding would give the seat to nobody and leave the quantum pinned at
    // zero -- measured on a live instance: three officers sat at "slice 0s" indefinitely while
    // holding their device. An uncontested holder instead rolls straight into a fresh quantum.
    const contended = device.order.length > 0
    for (const id of device.holders.keys()) {
      if (withinSlice(device, id)) continue
      if (!contended) {
        device.chargedMs.delete(id)
        device.prefillHeldMs.delete(id)
        device.holdSince.set(id, now())
        continue
      }
      const revocation = device.revocations.get(id)
      if (revocation) Deferred.doneUnsafe(revocation, Effect.succeed(true))
      handOverSeat(device, id, "slice-ended")
    }
    drain(device)
    armSliceWake(device)
  }

  const armSliceWake = (device: DeviceState) => {
    if (device.holders.size === 0 || device.sliceWake !== undefined) return
    const at = now()
    let next = Number.POSITIVE_INFINITY
    let longest = 0
    for (const id of device.holders.keys()) {
      const deadline = sliceDeadline(device, id)
      if (deadline !== undefined) next = Math.min(next, deadline)
      longest = Math.max(longest, sliceOf(device, id))
    }
    if (longest <= 0) return
    const delay = Math.max(SLICE_REPOKE_MS, Math.min(longest, next - at))
    device.sliceWake = setTimeout(() => {
      device.sliceWake = undefined
      expireSlices(device)
    }, delay)
  }

  const revokeExcess = (device: DeviceState) => {
    let excess = device.holders.size - device.concurrency
    if (excess <= 0) return
    const byKind = [
      ...holdersOfKind(device, "batch").reverse(),
      ...holdersOfKind(device, "interactive").reverse(),
    ]
    const ordered = [
      ...byKind.filter((id) => !withinSlice(device, id)),
      ...byKind.filter((id) => withinSlice(device, id)),
    ]
    for (const id of ordered) {
      const revocation = device.revocations.get(id)
      if (revocation === undefined) continue
      if (Deferred.doneUnsafe(revocation, Effect.succeed(false))) excess--
      if (excess <= 0) break
    }
  }

  const queue = (device: DeviceState, input: AdmitInput, kind: Kind, front: boolean) => {
    const deferred = Deferred.makeUnsafe<void>()
    device.waiters.set(input.sessionID, { deferred, kind })
    device.order = front ? [input.sessionID, ...device.order] : [...device.order, input.sessionID]
    drain(device)
    return Deferred.await(deferred).pipe(
      Effect.as<Admission>("granted"),
      Effect.onInterrupt(() =>
        Effect.sync(() => {
          device.waiters.delete(input.sessionID)
          device.order = device.order.filter((id) => id !== input.sessionID)
          device.revocations.delete(input.sessionID)
          if (!device.holders.has(input.sessionID)) device.ephemeral.delete(input.sessionID)
          drain(device)
        }),
      ),
    )
  }

  const admitKind = (input: AdmitInput, kind: Kind): Effect.Effect<Admission> =>
    Effect.suspend((): Effect.Effect<Admission> => {
      if (disabled()) return Effect.succeed("granted")
      const device = deviceFor(input.deviceKey)
      const declared = configuredConcurrency.get(input.deviceKey)
      if (declared !== undefined) device.concurrency = declared
      else if (input.concurrency !== undefined) device.concurrency = input.concurrency
      if (input.minRunMs !== undefined) device.sliceMs = input.minRunMs
      // 🔴 THERE IS ALWAYS A TIME SLICE. Owner, 2026-10-13: *"since we are using round-robin, there is
      // always Time slice, but Daedalu's model uses some default time slice."* A round robin needs a
      // quantum, and this is it: DEFAULTS to the same hour an operator declares for their own box.
      // `0` was not "a very long slice" — it was NO slice, so a device with no `devices` entry drew no
      // countdown and an officer coming back from a tool call owned nothing. Applied HERE rather than
      // in the profile so every admission path gets it, and an explicitly declared 0 still means what
      // it says: never yield.
      else if (device.sliceMs <= 0) device.sliceMs = DEFAULT_MIN_RUN_MS
      if (input.sliceMs !== undefined && input.sliceMs > 0) device.sessionSliceMs.set(input.sessionID, input.sliceMs)
      else device.sessionSliceMs.delete(input.sessionID)
      if (input.locality !== undefined) device.locality = input.locality
      if (input.ephemeral === true) device.ephemeral.add(input.sessionID)
      revokeExcess(device)
      if (device.holders.has(input.sessionID)) {
        device.settling.delete(input.sessionID)
        return Effect.succeed("held")
      }
      if (device.waiters.has(input.sessionID)) return Effect.succeed("held")
      if (!device.revocations.has(input.sessionID))
        device.revocations.set(input.sessionID, Deferred.makeUnsafe<boolean>())
      const front =
        input.background !== true &&
        (kind === "interactive" || (input.priority ?? 0) > 0 || withinSlice(device, input.sessionID))
      return queue(device, input, kind, front)
    })

  const admit = (input: AdmitInput): Effect.Effect<Admission> =>
    admitKind(
      input,
      input.background === true ? "batch" : isFocused(input.sessionClass) ? "interactive" : "batch",
    )

  const release = (input: ReleaseInput): Effect.Effect<void> =>
    Effect.sync(() => {
      const device = devices.get(input.deviceKey)
      if (!device) return
      const held = device.holders.get(input.sessionID)
      if (held !== undefined) {
        const keep = !device.ephemeral.has(input.sessionID) && (input.midTurn === true || input.idle !== true)
        if (keep) {
          if (input.midTurn !== true) stamp(device, input.sessionID)
          device.settling.add(input.sessionID)
          process.stderr.write(
            `[stage] mark:slice-hold at=${now()} pid=${process.pid} session=${input.sessionID} device=${
              input.deviceKey
            } held=${device.holdSince.get(input.sessionID) === undefined ? 0 : now() - device.holdSince.get(input.sessionID)!}ms charged=${
              device.chargedMs.get(input.sessionID) ?? 0
            }ms seat=KEPT reason=${input.midTurn === true ? "mid-turn" : "inside-slice"}\n`,
          )
        } else {
          handOverSeat(device, input.sessionID, "exited")
          const charged = chargedSoFar(device, input.sessionID, now())
          process.stderr.write(
            `[stage] mark:slice-charged at=${now()} pid=${process.pid} session=${input.sessionID} device=${input.deviceKey} charged=${
              charged - (device.chargedMs.get(input.sessionID) ?? 0)
            }ms chargedTotal=${charged}ms held=${
              (device.holdSince.get(input.sessionID) === undefined ? 0 : now() - device.holdSince.get(input.sessionID)!)
            }ms prefill=${device.prefillHeldMs.get(input.sessionID) ?? 0}ms\n`,
          )
          if (sliceOf(device, input.sessionID) > 0 && charged >= sliceOf(device, input.sessionID))
            device.chargedMs.delete(input.sessionID)
          else device.chargedMs.set(input.sessionID, charged)
          device.holdSince.delete(input.sessionID)
          device.prefillHeldMs.delete(input.sessionID)
        }
        const revocation = device.revocations.get(input.sessionID)
        if (revocation) Deferred.doneUnsafe(revocation, Effect.succeed(false))
        device.revocations.delete(input.sessionID)
      } else {
        const waiter = device.waiters.get(input.sessionID)
        if (waiter !== undefined) {
          device.waiters.delete(input.sessionID)
          device.order = device.order.filter((id) => id !== input.sessionID)
          device.revocations.delete(input.sessionID)
          device.ephemeral.delete(input.sessionID)
          Deferred.doneUnsafe(waiter.deferred, Effect.interrupt)
        }
      }
      drain(device)
      if (held) notifyBook()
    })


  const awaitRevocation: Interface["awaitRevocation"] = (input) =>
    Effect.suspend(() => {
      const revocation = devices.get(input.deviceKey)?.revocations.get(input.sessionID)
      return revocation === undefined ? Effect.never : Deferred.await(revocation)
    })

  const report: Interface["report"] = (input) =>
    Effect.sync(() => {
      const device = devices.get(input.deviceKey)
      if (device === undefined) {
        process.stderr.write(
          `[stage] mark:slice-prefill at=${now()} pid=${process.pid} session=${input.sessionID} device=${
            input.deviceKey
          } prefill=${input.prefillMs ?? "none"} verdict=unknown-device\n`,
        )
        return
      }
      if (!device.holders.has(input.sessionID)) {
        process.stderr.write(
          `[stage] mark:slice-prefill at=${now()} pid=${process.pid} session=${input.sessionID} device=${
            input.deviceKey
          } prefill=${input.prefillMs ?? "none"} verdict=not-holding\n`,
        )
        return
      }
      const prefill = input.prefillMs
      if (prefill === undefined || !Number.isFinite(prefill) || prefill <= 0) {
        process.stderr.write(
          `[stage] mark:slice-prefill at=${now()} pid=${process.pid} session=${input.sessionID} device=${
            input.deviceKey
          } prefill=${prefill ?? "none"} verdict=nothing-to-credit\n`,
        )
        return
      }
      process.stderr.write(
        `[stage] mark:slice-prefill at=${now()} pid=${process.pid} session=${input.sessionID} device=${
          input.deviceKey
        } prefill=${prefill}ms verdict=credited total=${
          (device.prefillHeldMs.get(input.sessionID) ?? 0) + prefill
        }ms\n`,
      )
      device.prefillHeldMs.set(input.sessionID, (device.prefillHeldMs.get(input.sessionID) ?? 0) + prefill)
      clearSliceWake(device)
      if (device.order.length > 0) armSliceWake(device)
    })

  const evict = (sessionID: string, reason: SeatReason = "exited"): Effect.Effect<void> =>
    Effect.sync(() => {
      for (const device of devices.values()) {
        device.holdSince.delete(sessionID)
        device.chargedMs.delete(sessionID)
        device.sessionSliceMs.delete(sessionID)
        device.prefillHeldMs.delete(sessionID)
        handOverSeat(device, sessionID, reason)
        const revocation = device.revocations.get(sessionID)
        if (revocation) Deferred.doneUnsafe(revocation, Effect.succeed(false))
        device.revocations.delete(sessionID)
        const waiter = device.waiters.get(sessionID)
        if (waiter) {
          device.waiters.delete(sessionID)
          device.order = device.order.filter((id) => id !== sessionID)
          Deferred.doneUnsafe(waiter.deferred, Effect.interrupt)
        }
        drain(device)
      }
      notifyBook()
    })

  const retain = (sessionID: string): Effect.Effect<void> =>
    Effect.sync(() => {
      for (const device of devices.values()) {
        if (!device.holders.has(sessionID)) device.revocations.delete(sessionID)
        const waiter = device.waiters.get(sessionID)
        if (waiter) {
          device.waiters.delete(sessionID)
          device.order = device.order.filter((id) => id !== sessionID)
          Deferred.doneUnsafe(waiter.deferred, Effect.interrupt)
        }
        drain(device)
      }
    })

  const snapshot: Interface["snapshot"] = () =>
    Effect.sync(() =>
      [...devices.entries()].map(([deviceKey, device]): DeviceSnapshot => {
        const at = now()
        const holds: Record<string, number> = {}
        const midTurn: string[] = []
        for (const [id] of device.holdSince) {
          if (sliceOf(device, id) <= 0) continue
          const deadline = sliceDeadline(device, id)
          if (deadline !== undefined) holds[id] = Math.max(0, deadline - at)
          if (!device.holders.has(id)) midTurn.push(id)
        }
        return {
          deviceKey,
          concurrency: device.concurrency,
          minRunMs: device.sliceMs,
          ...(device.locality === undefined ? {} : { locality: device.locality }),
          inFlightInteractive: holdersOfKind(device, "interactive"),
          inFlightBatch: holdersOfKind(device, "batch"),
          inFlightMidTurn: midTurn,
          waiting: [...device.order],
          inFlightHoldMs: holds,
          queue: [...device.order],
        }
      }),
    )

  const syncDevices: Interface["syncDevices"] = (entries) =>
    Effect.sync(() => {
      for (const id of new Set([...configuredConcurrency.keys(), ...Object.keys(entries)])) {
        const declared = entries[id]?.concurrency
        if (declared === undefined) configuredConcurrency.delete(id)
        else configuredConcurrency.set(id, declared)
        const device = devices.get(id)
        if (device === undefined) continue
        if (declared !== undefined) {
          device.concurrency = declared
          revokeExcess(device)
        }
        drain(device)
      }
    })

  const sliceHeld: Interface["sliceHeld"] = (input) =>
    Effect.sync(() => {
      const device = devices.get(input.deviceKey)
      if (device === undefined) return false
      return device.holders.has(input.sessionID) || withinSlice(device, input.sessionID)
    })

  return {
    admit,
    release,
    awaitRevocation,
    sliceHeld,
    syncDevices,
    refreshDevices: () => Effect.void,
    report,
    evict,
    retain,
    snapshot,
    book,
  }
}

export interface OnSeatOptions<A, E, R> {
  readonly after: "mid-turn" | "idle"
  readonly wait?: { readonly ms: number; readonly onTimeout: Effect.Effect<A, E, R> }
  readonly onRevoked?: Effect.Effect<A, E, R>
}

export const onSeat = <A, E, R>(
  scheduler: Interface,
  slot: AdmitInput,
  effect: Effect.Effect<A, E, R>,
  options: OnSeatOptions<A, E, R>,
): Effect.Effect<A, E, R> =>
  Effect.suspend(() => {
    let admission: Admission | undefined
    const admitted = scheduler.admit(slot).pipe(
      Effect.tap((outcome) =>
        Effect.sync(() => {
          admission = outcome
        }),
      ),
      Effect.as(true),
    )
    const waited =
      options.wait === undefined
        ? admitted
        : admitted.pipe(Effect.timeoutOrElse({ duration: options.wait.ms, orElse: () => Effect.succeed(false) }))
    const giveBack = Effect.suspend(() =>
      admission === "held"
        ? Effect.void
        : scheduler.release({
            sessionID: slot.sessionID,
            deviceKey: slot.deviceKey,
            ...(admission === "granted" && options.after === "mid-turn" ? { midTurn: true } : { idle: true }),
          }),
    )
    const onRevoked = options.onRevoked
    const work =
      onRevoked === undefined
        ? effect
        : Effect.raceFirst(
            effect,
            scheduler
              .awaitRevocation({ sessionID: slot.sessionID, deviceKey: slot.deviceKey })
              .pipe(Effect.flatMap((revoked) => (revoked ? onRevoked : Effect.never))),
          )
    return waited.pipe(
      Effect.flatMap((seated) => (seated || options.wait === undefined ? work : options.wait.onTimeout)),
      Effect.ensuring(giveBack),
    )
  })

export const SLICE_BOOK_KEY = "scheduler_slice_book"
export const SLICE_BOOK_FLUSH_MS = 5_000

export const configuredLayer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const settings = yield* SettingsConfigStore.Service
    const stored = yield* settings.all()
    const restored = (stored[SLICE_BOOK_KEY] ?? {}) as Readonly<Record<string, number>>
    const service = make({
      restored,
      onBook: (book) => {
        latest = book
        dirty = true
      },
    })
    let latest: Readonly<Record<string, number>> = restored
    let dirty = false
    const flush = Effect.suspend(() => {
      if (!dirty) return Effect.void
      dirty = false
      return settings.set(SLICE_BOOK_KEY, latest as Record<string, number>).pipe(Effect.ignore)
    })
    yield* Effect.forkScoped(
      Effect.forever(Effect.sleep(SLICE_BOOK_FLUSH_MS).pipe(Effect.andThen(flush))).pipe(
        Effect.catchCause(() => Effect.void),
      ),
    )
    const sync = () =>
      Effect.flatMap(settings.all(), (entries) =>
        service.syncDevices((entries.devices ?? {}) as Readonly<Record<string, { readonly concurrency?: number }>>),
      )
    const { ConfigStoreWrite } = yield* Effect.promise(() => import("../config-store-write"))
    yield* ConfigStoreWrite.registerReload("devices", sync)
    yield* sync()
    return Service.of({
      ...service,
      refreshDevices: () => sync().pipe(Effect.andThen(flush)),
      evict: (sessionID, reason) => service.evict(sessionID, reason).pipe(Effect.andThen(flush)),
    })
  }),
)

export const layer = configuredLayer.pipe(Layer.provide(SettingsConfigStore.defaultLayer))

export const node = makeGlobalNode({ service: Service, layer, deps: [] })
