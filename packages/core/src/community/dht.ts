export * as CommunityDht from "./dht"

import { spawn } from "node:child_process"
import { existsSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { Context, Effect, Layer, Semaphore } from "effect"
import { CommunityConsent } from "./consent"
import { makeGlobalNode } from "../effect/app-node"
import { OwnedProcesses } from "../util/owned-processes"


export const DHT_TIMEOUT_MS = 40_000

export const MAX_DHT_PEERS = 8

export const dhtExecutableName = (platform: NodeJS.Platform = process.platform): string =>
  platform === "win32" ? "novaclaw-dht.exe" : "novaclaw-dht"

export const binaryPath = (): string => {
  const override = process.env["NOVACLAW_DHT_BINARY"]
  if (override !== undefined && override !== "") return override
  const exe = dhtExecutableName()

  const beside = path.join(path.dirname(process.execPath), exe)
  if (existsSync(beside)) return beside

  const resources = (process as { resourcesPath?: string }).resourcesPath
  if (resources !== undefined && resources !== "") {
    const packaged = path.join(resources, "dht", exe)
    if (existsSync(packaged)) return packaged
  }

  return fileURLToPath(new URL(`../../../dht/build/${exe}`, import.meta.url))
}

export const parse = (line: string): ReadonlyArray<string> => {
  try {
    const reply = JSON.parse(line) as { peers?: unknown }
    if (!Array.isArray(reply.peers)) return []
    const seen = new Set<string>()
    for (const entry of reply.peers) {
      if (typeof entry !== "string") continue
      const address = entry.trim()
      if (!/^[A-Za-z0-9._:\-[\]]+:\d{1,5}$/.test(address)) continue
      seen.add(address)
      if (seen.size >= MAX_DHT_PEERS) break
    }
    return [...seen]
  } catch {
    return []
  }
}

export { isAnnounceable, splitAnnounce } from "./address"

import { CommunityAddress } from "./address"

export const MAX_REPLY_BYTES = 64 * 1024

export const readLines = (state: { buffer: string }, chunk: string): ReadonlyArray<string> | undefined => {
  state.buffer += chunk
  const lines: string[] = []
  for (;;) {
    const at = state.buffer.indexOf("\n")
    if (at < 0) break
    lines.push(state.buffer.slice(0, at))
    state.buffer = state.buffer.slice(at + 1)
  }
  if (Buffer.byteLength(state.buffer, "utf8") > MAX_REPLY_BYTES) return undefined
  return lines
}

export const announcedOk = (line: string): boolean => {
  try {
    return (JSON.parse(line) as { announced?: unknown }).announced === true
  } catch {
    return false
  }
}

export interface Node {
  readonly write: (line: string) => void
  readonly onLine: (handler: (line: string) => void) => void
  readonly onExit: (handler: () => void) => void
  readonly stop: () => void
}

export interface Options {
  readonly binary?: string
  readonly timeoutMs?: number
  readonly start?: (binary: string, bootstrap?: ReadonlyArray<string>) => Node | undefined
}

export interface Interface {
  readonly find: (input?: { readonly announce?: string }) => Effect.Effect<ReadonlyArray<string>>
  readonly announced: () => Effect.Effect<
    | {
        readonly address: string
        readonly published: boolean
        readonly reason?: string
      }
    | undefined
  >
  readonly withdraw: () => Effect.Effect<void>
}

export class Service extends Context.Service<Service, Interface>()("@novaclaw/v2/CommunityDht") {}

let live: { readonly settle: (input: Gate) => Effect.Effect<void> } | undefined

export interface Gate {
  readonly participates: boolean
  readonly announce?: string
  readonly bootstrap?: ReadonlyArray<string>
}

export const reconcile = (input: Gate): Effect.Effect<void> => live?.settle(input) ?? Effect.void

const bootstrapNow = (): ReadonlyArray<string> => {
  const stored = CommunityConsent.storedConfig() as
    | { community?: { dht?: { bootstrap?: unknown } } }
    | undefined
  const list = stored?.community?.dht?.bootstrap
  return Array.isArray(list) ? list.filter((entry): entry is string => typeof entry === "string") : []
}

export const layerWith = (options: Options = {}): Layer.Layer<Service> =>
  Layer.effect(
    Service,
    Effect.gen(function* () {
      const binary = options.binary ?? binaryPath()
      const timeoutMs = options.timeoutMs ?? DHT_TIMEOUT_MS
      const start = options.start ?? startNode

      const gate = yield* Semaphore.make(1)

      let node: Node | undefined
      let alive = false
      let dialledWith: ReadonlyArray<string> = []
      let announced: string | undefined
      let lastAnnounce: { readonly address: string; readonly published: boolean; readonly reason?: string } | undefined
      let pending: ((line: string | undefined) => void) | undefined

      const ensure = (): Node | undefined => {
        if (alive && node !== undefined) return node
        node = undefined
        announced = undefined
        dialledWith = bootstrapNow()
        const started = start(binary, dialledWith)
        if (started === undefined) return undefined
        node = started
        alive = true
        started.onLine((line) => {
          if (node !== started) return
          const settle = pending
          pending = undefined
          settle?.(line)
        })
        started.onExit(() => {
          if (node !== started) return
          alive = false
          const settle = pending
          pending = undefined
          settle?.(undefined)
        })
        return started
      }

      const ask = (request: string) =>
        Effect.callback<string | undefined>((resume) => {
          const started = ensure()
          if (started === undefined) return resume(Effect.succeed(undefined))
          pending = (line) => resume(Effect.succeed(line))
          try {
            started.write(`${request}\n`)
          } catch {
            pending = undefined
            resume(Effect.succeed(undefined))
          }
        }).pipe(
          Effect.timeoutOption(timeoutMs),
          Effect.map((reply) => (reply._tag === "None" ? undefined : reply.value)),
          Effect.tap((reply) =>
            Effect.sync(() => {
              if (reply === undefined) stop()
            }),
          ),
          Effect.catchCause(() => Effect.succeed(undefined)),
        )

      const stop = () => {
        alive = false
        announced = undefined
        const settle = pending
        pending = undefined
        settle?.(undefined)
        try {
          node?.stop()
        } catch {
          // Already gone. A failure to stop must never fail anything.
        }
        node = undefined
      }

      yield* Effect.addFinalizer(() => Effect.sync(stop))

      const find: Interface["find"] = (input) =>
        gate.withPermits(1)(
          Effect.gen(function* () {
            yield* Effect.sync(ensure)

            const advertise =
              input?.announce !== undefined && CommunityAddress.isAnnounceable(input.announce) ? input.announce.trim() : undefined
            if (advertise !== undefined && advertise !== announced) {
              const reply = yield* ask(JSON.stringify({ op: "announce", addr: advertise }))
              const published = reply !== undefined && announcedOk(reply)
              if (published) announced = advertise
              lastAnnounce = {
                address: advertise,
                published,
                ...(published ? {} : { reason: node === undefined ? "no-sidecar" : "refused" }),
              }
            }
            const reply = yield* ask(JSON.stringify({ op: "find" }))
            return reply === undefined ? [] : parse(reply)
          }),
        )

      const withdrawAndStop = gate.withPermits(1)(
        Effect.gen(function* () {
          if (!alive || node === undefined) return
          yield* ask(JSON.stringify({ op: "withdraw" }))
          yield* Effect.sync(stop)
          lastAnnounce = undefined
        }),
      )

      const settle = (input: Gate) =>
        !input.participates ||
        (input.announce ?? "").trim() !== (announced ?? "") ||
        (input.bootstrap ?? bootstrapNow()).join(" ") !== dialledWith.join(" ")
          ? withdrawAndStop
          : Effect.void

      live = { settle }
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          live = undefined
        }),
      )

      return Service.of({ find, announced: () => Effect.sync(() => lastAnnounce), withdraw: () => withdrawAndStop })
    }),
  )

export const layer: Layer.Layer<Service> = layerWith()

export const node = makeGlobalNode({ service: Service, layer, deps: [] })

const startNode = (binary: string, bootstrap?: ReadonlyArray<string>): Node | undefined => {
  if (process.env.NODE_ENV === "test") return undefined
  try {
    const env =
      bootstrap === undefined || bootstrap.length === 0
        ? process.env
        : { ...process.env, NOVACLAW_DHT_BOOTSTRAP: bootstrap.join(" ") }
    const child = spawn(binary, [], { stdio: ["pipe", "pipe", "ignore"], env, windowsHide: true })
    const releaseOwned = OwnedProcesses.register(child)
    const state = { buffer: "" }
    let onLine: ((line: string) => void) | undefined
    let onExit: (() => void) | undefined
    child.on("error", () => onExit?.())
    child.on("close", () => {
      releaseOwned()
      onExit?.()
    })
    child.stdin.on("error", () => onExit?.())
    child.stdout.on("error", () => onExit?.())
    child.stdout.on("data", (chunk: Buffer) => {
      const lines = readLines(state, chunk.toString())
      if (lines === undefined) {
        try {
          child.kill()
        } catch {
          // Already gone.
        }
        onExit?.()
        return
      }
      for (const line of lines) onLine?.(line)
    })
    return {
      write: (line) => child.stdin.write(line),
      onLine: (handler) => {
        onLine = handler
      },
      onExit: (handler) => {
        onExit = handler
      },
      stop: () => {
        releaseOwned()
        child.stdin.end()
        child.kill()
      },
    }
  } catch {
    return undefined
  }
}
