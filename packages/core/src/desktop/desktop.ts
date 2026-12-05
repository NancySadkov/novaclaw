export * as Desktop from "./desktop"

import { hostname } from "node:os"
import { Context, Effect, Layer, Schema, Semaphore } from "effect"
import { Config } from "../config"
import { DeviceLink } from "../device-link/device-link"
import { DeviceLinkRegistry } from "../device-link/device-link-registry"
import { makeLocationNode } from "../effect/app-node"
import type { ConfigComputer } from "../config/computer"
import { DesktopLocalHost } from "./local-host"
import { DesktopProtocol } from "./protocol"
import { WindowsHost } from "./windows-host"

export type Rect = DesktopProtocol.Rect
export type Input = DesktopProtocol.Input
export type Button = DesktopProtocol.Button
export type ScrollDirection = DesktopProtocol.ScrollDirection

export const SERVER = "server"

export interface Machine {
  readonly id: string
  readonly label: string
  readonly platform: DesktopProtocol.Platform
  readonly local: boolean
}

export interface Window extends DesktopProtocol.WindowInfo {
  readonly id: string
  readonly machine: string
}

export interface Capture {
  readonly png: Uint8Array
  readonly width: number
  readonly height: number
  readonly flashed: boolean
  readonly flashMs: number
}

export interface Caller {
  readonly sessionID: string
  readonly agent: string
}

export type Target = { readonly machine: string } | { readonly window: string }

export class DesktopError extends Schema.TaggedErrorClass<DesktopError>()("Desktop.DesktopError", {
  message: Schema.String,
}) {}

export interface Listing {
  readonly windows: ReadonlyArray<Window>
  readonly unreachable: ReadonlyArray<{ readonly machine: string; readonly reason: string }>
}

export interface Interface {
  readonly machines: (caller: Caller) => Effect.Effect<ReadonlyArray<Machine>>
  readonly windows: (caller: Caller) => Effect.Effect<Listing>
  readonly window: (caller: Caller, id: string) => Effect.Effect<Window, DesktopError>
  readonly screen: (caller: Caller, machine: string) => Effect.Effect<Rect, DesktopError>
  readonly windowAt: (caller: Caller, machine: string, point: { readonly x: number; readonly y: number }) => Effect.Effect<Window, DesktopError>
  readonly capture: (caller: Caller, target: Target, region?: Rect) => Effect.Effect<Capture, DesktopError>
  readonly send: (caller: Caller, window: string, input: Input) => Effect.Effect<string, DesktopError>
  readonly readText: (caller: Caller, window: string) => Effect.Effect<string, DesktopError>
  readonly elements: (caller: Caller, window: string, match?: string) => Effect.Effect<string, DesktopError>
  readonly assist: (caller: Caller, window: string, on: boolean) => Effect.Effect<string, DesktopError>
}

export class Service extends Context.Service<Service, Interface>()("@novaclaw/v2/Desktop") {}

export const windowID = (machine: string, handle: string): string => `${machine}:${handle}`

export const parseWindowID = (id: string): { readonly machine: string; readonly handle: string } | undefined => {
  const at = id.trim().lastIndexOf(":")
  if (at <= 0) return undefined
  const machine = id.trim().slice(0, at)
  const handle = id.trim().slice(at + 1)
  return /^[0-9]+$/.test(handle) ? { machine, handle } : undefined
}

const lanes = new Map<string, Semaphore.Semaphore>()
const lane = (machine: string) => {
  const existing = lanes.get(machine)
  if (existing) return existing
  const created = Semaphore.makeUnsafe(1)
  lanes.set(machine, created)
  return created
}

export const DESKTOP_CAPABILITY: DeviceLink.Capability = "desktop"

export const make = (deps: {
  readonly local: () => Effect.Effect<DesktopProtocol.Host | undefined>
  readonly link: DeviceLink.Interface
}): Interface => {
  const local = Effect.suspend(deps.local)

  const remoteHost = (caller: Caller, device: DeviceLink.Device): DesktopProtocol.Host => ({
    platform: "windows",
    perform: async (request) => {
      const outcome = await Effect.runPromise(
        deps.link.call({
          sessionID: caller.sessionID,
          agent: caller.agent,
          device: device.id,
          capability: DESKTOP_CAPABILITY,
          action: "desktop",
          args: { request },
          timeoutMs: WindowsHost.REQUEST_TIMEOUT_MS,
        }),
      )
      if (!outcome.ok) throw new Error(outcome.error)
      let parsed: unknown
      try {
        parsed = JSON.parse(outcome.output)
      } catch {
        throw new Error(`${device.label} answered with unreadable data`)
      }
      return DesktopProtocol.checkReply(request.op, parsed)
    },
  })

  const devices = deps.link.devices().pipe(
    Effect.map((all) => all.filter((device) => device.enabled.includes(DESKTOP_CAPABILITY))),
  )

  const machines = (_caller: Caller) =>
    Effect.gen(function* () {
      const host = yield* local
      const remote = yield* devices
      return [
        ...(host ? [{ id: SERVER, label: hostname(), platform: host.platform, local: true }] : []),
        ...remote.map((device) => ({ id: device.id, label: device.label, platform: "windows" as const, local: false })),
      ] satisfies Machine[]
    })

  const hostOf = (caller: Caller, machine: string) =>
    Effect.gen(function* () {
      if (machine === SERVER) {
        const host = yield* local
        if (host) return host
        return yield* new DesktopError({
          message: "this server has no screen to use: on Linux set computer.display to an X display such as \":0\"",
        })
      }
      const device = (yield* devices).find((entry) => entry.id === machine)
      if (device) return remoteHost(caller, device)
      const known = yield* machines(caller)
      return yield* new DesktopError({
        message: `no desktop called ${machine} is reachable. Reachable: ${known.map((entry) => entry.id).join(", ") || "none"}`,
      })
    })

  const perform = <K extends DesktopProtocol.Op>(caller: Caller, machine: string, request: DesktopProtocol.RequestOf<K>) =>
    Effect.gen(function* () {
      const host = yield* hostOf(caller, machine)
      return yield* lane(machine).withPermit(
        Effect.tryPromise({
          try: () => host.perform(request),
          catch: (error) => new DesktopError({ message: error instanceof Error ? error.message : String(error) }),
        }),
      )
    })

  const located = (id: string) => {
    const parsed = parseWindowID(id)
    return parsed
      ? Effect.succeed(parsed)
      : Effect.fail(new DesktopError({ message: `${JSON.stringify(id)} is not a window id; ids look like "server:123456" and come from the window list` }))
  }

  const named = (machine: string, info: DesktopProtocol.WindowInfo): Window => ({ ...info, id: windowID(machine, info.handle), machine })

  const window = (caller: Caller, id: string) =>
    Effect.gen(function* () {
      const { machine, handle } = yield* located(id)
      return named(machine, yield* perform(caller, machine, { op: "inspect", handle }))
    })

  const onWindow =
    <K extends "read_text" | "elements" | "input" | "assist" | "unassist">(op: K) =>
    (caller: Caller, id: string, extra: Omit<DesktopProtocol.RequestOf<K>, "op" | "handle">) =>
      Effect.gen(function* () {
        const { machine, handle } = yield* located(id)
        return yield* perform(caller, machine, { op, handle, ...extra } as unknown as DesktopProtocol.RequestOf<K>)
      })

  return {
    machines,
    windows: (caller) =>
      Effect.gen(function* () {
        const listed = yield* Effect.forEach(
          yield* machines(caller),
          (machine) =>
            perform(caller, machine.id, { op: "windows" }).pipe(
              Effect.map((rows) => ({ windows: rows.map((row) => named(machine.id, row)) })),
              Effect.catch((error) => Effect.succeed({ unreachable: { machine: machine.id, reason: error.message } })),
            ),
          { concurrency: "unbounded" },
        )
        return {
          windows: listed.flatMap((entry) => ("windows" in entry ? entry.windows : [])),
          unreachable: listed.flatMap((entry) => ("unreachable" in entry ? [entry.unreachable] : [])),
        }
      }),
    window,
    screen: (caller, machine) => perform(caller, machine, { op: "screen" }),
    windowAt: (caller, machine, point) =>
      Effect.gen(function* () {
        const found = yield* perform(caller, machine, { op: "at", x: Math.round(point.x), y: Math.round(point.y) })
        return yield* window(caller, windowID(machine, found.handle))
      }),
    capture: (caller, target, region) =>
      Effect.gen(function* () {
        const where = "window" in target ? yield* located(target.window) : { machine: target.machine, handle: undefined }
        const shot = yield* perform(caller, where.machine, {
          op: "capture",
          ...(where.handle === undefined ? {} : { handle: where.handle }),
          ...(region === undefined ? {} : { region }),
        })
        return {
          png: Buffer.from(shot.png, "base64"),
          width: shot.width,
          height: shot.height,
          flashed: shot.flashed,
          flashMs: shot.flashMs,
        }
      }),
    send: (caller, id, input) => onWindow("input")(caller, id, { input }),
    readText: (caller, id) => onWindow("read_text")(caller, id, {}),
    elements: (caller, id, match) => onWindow("elements")(caller, id, match === undefined ? {} : { match }),
    assist: (caller, id, on) => onWindow(on ? "assist" : "unassist")(caller, id, {}),
  }
}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const config = yield* Config.Service
    const link = yield* DeviceLink.Service
    return Service.of(
      make({
        local: () =>
          config.entries().pipe(
            Effect.map((entries) =>
              DesktopLocalHost.get((Config.latest(entries, "computer") as ConfigComputer.Info | undefined)?.display),
            ),
          ),
        link,
      }),
    )
  }),
)

export const node = makeLocationNode({
  service: Service,
  layer,
  deps: [Config.node, DeviceLinkRegistry.bridgeNode],
})
