export * as SessionWorkerServices from "./services"

import { Effect, Layer, Schema, Stream } from "effect"
import { EventV2 } from "@novaclaw/core/event"
import { Access } from "@novaclaw/core/access"
import { SessionV2 } from "@novaclaw/core/session"
import { SessionScheduler } from "@novaclaw/core/session/scheduler"
import { ColleagueHandoff } from "@novaclaw/core/session/colleague-handoff"
import { SessionSchema } from "@novaclaw/core/session/schema"
import { WorkProjects } from "@novaclaw/core/work-project/store"
import { LocalModelManager } from "@novaclaw/core/local-model-manager"
import { SessionDriveState } from "@novaclaw/core/session/runner/drive-state"
import { DeviceLink } from "@novaclaw/core/device-link/device-link"
import { DeviceLinkRegistry } from "@novaclaw/core/device-link/device-link-registry"
import { SessionWorkerLinkBridge } from "./link-bridge"
import { Log } from "@novaclaw/schema/log"
import type { LocalModel } from "@novaclaw/schema/local-model"
import type { ConfigLocalModelCatalog } from "@novaclaw/core/config/local-model-catalog"
import { SessionWorkerProtocol } from "@novaclaw/core/session/execution/worker-protocol"
import { EventManifest } from "@novaclaw/schema/event-manifest"
import { AgentV2 } from "@novaclaw/core/agent"
import type { SessionWorkerCapabilities } from "./capabilities"
import { makeGlobalNode, makeLocationNode } from "@novaclaw/core/effect/app-node"
import { LayerNode } from "@novaclaw/core/effect/layer-node"

const unavailable = (operation: string) => new Error(`${operation} is host-only in a session worker`)
const hostEvents = new Set<string>(EventManifest.ServerDefinitions.map((definition) => definition.type))

const LIVE_DELTA_TYPES = new Set(["session.next.text.delta", "session.next.reasoning.delta"])
const LIVE_DELTA_FLUSH_MS = 16

type QueuedLiveDelta = {
  readonly definition: EventV2.Definition
  readonly data: Record<string, unknown>
  readonly metadata: Record<string, unknown> | undefined
  readonly key: string
}

const liveDeltaKey = (type: string, data: Record<string, unknown>) =>
  [type, data.sessionID, data.assistantMessageID, data.textID ?? data.reasoningID].join("\0")

export function make(capabilities: SessionWorkerCapabilities.Capabilities): {
  readonly events: EventV2.Interface
  readonly access: Access.Interface
  readonly scheduler: SessionScheduler.Interface
  readonly colleague: ColleagueHandoff.Interface
  readonly projects: WorkProjects.Interface
  readonly localModel: LocalModelManager.Interface
  readonly driveState: SessionDriveState.Interface
  readonly link: DeviceLink.Interface
} {
  let liveDeltaQueue: QueuedLiveDelta[] = []
  let liveDeltaTimer: ReturnType<typeof setTimeout> | undefined
  let liveDeltaWrites = Promise.resolve()

  const flushLiveDeltas = () => {
    if (liveDeltaTimer !== undefined) {
      clearTimeout(liveDeltaTimer)
      liveDeltaTimer = undefined
    }
    if (liveDeltaQueue.length === 0) return liveDeltaWrites
    const queued = liveDeltaQueue
    liveDeltaQueue = []
    liveDeltaWrites = liveDeltaWrites.then(async () => {
      for (const item of queued) {
        const encoded = Schema.encodeUnknownSync(item.definition.data)(item.data)
        await capabilities.publishEvent(item.definition.type, encoded, item.metadata)
      }
    })
    return liveDeltaWrites
  }

  const scheduleLiveDeltaFlush = () => {
    if (liveDeltaTimer !== undefined) return
    liveDeltaTimer = setTimeout(() => {
      liveDeltaTimer = undefined
      void flushLiveDeltas().catch(() => {})
    }, LIVE_DELTA_FLUSH_MS)
  }

  const events: EventV2.Interface = {
    publish: (definition, data, options) => {
      if (options?.commit) return Effect.die(unavailable("event commit callback"))
      if (options?.id) return Effect.die(unavailable("caller-assigned event id"))
      if (!hostEvents.has(definition.type)) {
        if (definition.durable) return Effect.die(unavailable(`durable ${definition.type} event publication`))
        return Effect.succeed({
          id: EventV2.ID.create(),
          type: definition.type,
          data,
          ...(options?.metadata === undefined ? {} : { metadata: options.metadata }),
        })
      }

      if (LIVE_DELTA_TYPES.has(definition.type)) {
        const delta = data as Record<string, unknown>
        const key = liveDeltaKey(definition.type, delta)
        const metadata = options?.metadata
        const previous = liveDeltaQueue.at(-1)
        if (previous && previous.key === key && previous.metadata === metadata) {
          previous.data.delta = `${previous.data.delta as string}${delta.delta as string}`
        } else {
          liveDeltaQueue.push({
            definition,
            data: { ...delta },
            metadata,
            key,
          })
        }
        scheduleLiveDeltaFlush()
        return Effect.succeed({
          id: EventV2.ID.create(),
          type: definition.type,
          data,
          ...(metadata === undefined ? {} : { metadata }),
        })
      }

      const encoded = Schema.encodeUnknownSync(definition.data)(data)
      return Effect.promise(() => flushLiveDeltas()).pipe(
        Effect.andThen(Effect.promise(() => capabilities.publishEvent(definition.type, encoded, options?.metadata))),
        Effect.map((published) => ({
          id: published.eventID,
          type: definition.type,
          data,
          ...(published.durable === undefined ? {} : { durable: published.durable }),
        })),
      )
    },
    subscribe: () => Stream.die(unavailable("event subscription")),
    all: () => Stream.die(unavailable("event stream")),
    durable: () => Stream.die(unavailable("durable event stream")),
    listen: () => Effect.succeed(Effect.void),
    project: () => Effect.die(unavailable("event projector")),
    replay: () => Effect.die(unavailable("event replay")),
    replayAll: () => Effect.die(unavailable("event replay")),
    remove: () => Effect.die(unavailable("event removal")),
    claim: () => Effect.die(unavailable("event ownership claim")),
  }

  const unchecked = (request: Access.Request) =>
    new Access.DeniedError({ need: request.need, subjects: request.subjects, reason: "unchecked", folders: [] })

  const check = (request: Access.Request): Effect.Effect<void, Access.DeniedError | SessionV2.NotFoundError> =>
    Effect.tryPromise({
      try: (signal) => capabilities.checkAccess(request, signal),
      catch: () => unchecked(request),
    }).pipe(
      Effect.flatMap((result): Effect.Effect<void, Access.DeniedError | SessionV2.NotFoundError> => {
        switch (result.outcome) {
          case "allowed":
            return Effect.void
          case "denied":
            return Effect.fail(result.denial === undefined ? unchecked(request) : new Access.DeniedError(result.denial))
          case "session-missing":
            return Effect.fail(new SessionV2.NotFoundError({ sessionID: request.sessionID }))
          case "rejected":
            return Effect.fail(unchecked(request))
        }
      }),
    )

  const access: Access.Interface = {
    check,
    fullAccess: (sessionID, agent) =>
      check({ sessionID, ...(agent === undefined ? {} : { agent }), need: "privileged", subjects: ["full access"] }).pipe(
        Effect.as(true),
        Effect.catchTag("Access.DeniedError", () => Effect.succeed(false)),
      ),
    folders: (sessionID, agent) =>
      Effect.promise((signal) => capabilities.accessFolders(agent, signal)).pipe(
        Effect.flatMap((result): Effect.Effect<Access.Folders, SessionV2.NotFoundError> =>
          result.outcome === "allowed" && result.folders !== undefined
            ? Effect.succeed(result.folders)
            : result.outcome === "session-missing"
              ? Effect.fail(new SessionV2.NotFoundError({ sessionID }))
              : Effect.die(new Error(`the server answered a folder request with ${result.outcome}`)),
        ),
      ),
  }

  const scheduler: SessionScheduler.Interface = {
    admit: (request) => Effect.promise((signal) => capabilities.admitDevice(request, signal)),
    release: (request) => Effect.promise((signal) => capabilities.releaseDevice(request, signal)).pipe(Effect.asVoid),
    awaitRevocation: (request) => Effect.promise((signal) => capabilities.awaitDeviceRevocation(request, signal)),
    sliceHeld: (request) => Effect.promise((signal) => capabilities.deviceSliceHeld(request, signal)),
    syncDevices: () => Effect.die(unavailable("scheduler device configuration")),
    refreshDevices: () => Effect.promise((signal) => capabilities.refreshDevices(signal)).pipe(Effect.asVoid),
    report: (request) => Effect.promise((signal) => capabilities.reportDevice(request, signal)).pipe(Effect.asVoid),
    evict: () => Effect.die(unavailable("scheduler eviction")),
    retain: () => Effect.die(unavailable("scheduler seat retention")),
    snapshot: () => Effect.die(unavailable("scheduler snapshot")),
  }

  const colleague: ColleagueHandoff.Interface = {
    hire: (request) =>
      Effect.promise((signal) => capabilities.colleague({ op: "hire", title: request.title, brief: request.brief }, signal)).pipe(
        Effect.flatMap((reply): Effect.Effect<ColleagueHandoff.HireOutcome> =>
          reply.outcome === "hired" && reply.hiredID !== undefined
            ? Effect.succeed({ id: reply.hiredID, name: reply.hiredName ?? reply.hiredID })
            : reply.outcome === "hire-refused"
              ? Effect.succeed({ refused: reply.reason ?? "The instance has reached its officer limit." })
              : Effect.die(unavailable("colleague hire")),
        ),
      ),
    retire: (colleague) =>
      Effect.promise((signal) => capabilities.colleague({ op: "retire", colleague }, signal)).pipe(
        Effect.flatMap((reply) =>
          reply.outcome === "retired" ? Effect.succeed(true) : Effect.die(unavailable("colleague retire")),
        ),
      ),
    setSuperior: (request) =>
      Effect.promise((signal) =>
        capabilities.colleague({ op: "set_superior", colleague: request.colleague, superior: request.superior }, signal),
      ).pipe(
        Effect.flatMap((reply) =>
          reply.outcome === "organized"
            ? Effect.succeed(true)
            : reply.outcome === "organization-refused"
              ? Effect.succeed(false)
              : Effect.die(unavailable("colleague organization")),
        ),
      ),
    deliver: (request) =>
      Effect.promise((signal) =>
        capabilities.colleague({ op: "ask", colleague: request.colleague, message: request.message }, signal),
      ).pipe(
        Effect.flatMap((reply): Effect.Effect<ColleagueHandoff.Delivery> => {
          if (reply.outcome === "delivered")
            return Effect.succeed({
              delivered: true,
              started: reply.started ?? false,
              human: reply.human,
              recipient: reply.recipient,
              redirected: reply.redirected,
              deferred: reply.deferred,
            })
          if (reply.outcome === "refused")
            return Effect.succeed({
              delivered: false,
              started: false,
              refused: reply.reason ?? "That hand-off was refused by this instance's colleague-loop limit.",
            })
          return Effect.die(unavailable("colleague hand-off"))
        }),
      ),
    promptAsOperator: (request) =>
      Effect.promise((signal) =>
        capabilities.colleague({ op: "prompt", colleague: request.colleague, message: request.message }, signal),
      ).pipe(
        Effect.flatMap((reply): Effect.Effect<ColleagueHandoff.OperatorPrompt> => {
          if (reply.outcome === "prompted" && reply.recipient !== undefined && reply.chatID !== undefined)
            return Effect.succeed({
              recipient: reply.recipient,
              chatID: SessionSchema.ID.make(reply.chatID),
              started: reply.started ?? false,
            })
          if (reply.outcome === "refused")
            return Effect.succeed({ refused: reply.reason ?? "This instance refused the direct prompt." })
          return Effect.die(unavailable("operator prompt"))
        }),
      ),
    deliverGroup: (request) =>
      Effect.promise((signal) =>
        capabilities.colleague({ op: "ask_group", colleagues: [...request.colleagues], message: request.message }, signal),
      ).pipe(
        Effect.flatMap((reply): Effect.Effect<ColleagueHandoff.GroupDelivery> => {
          if (reply.outcome === "group-delivered")
            return Effect.succeed({
              delivered: reply.delivered ?? [],
              missing: reply.missing ?? [],
              started: reply.started ?? false,
              ...(reply.conversation === undefined ? {} : { conversation: reply.conversation }),
            })
          if (reply.outcome === "refused")
            return Effect.succeed({
              delivered: [],
              missing: [],
              started: false,
              refused: reply.reason ?? "That hand-off was refused by this instance's colleague-loop limit.",
            })
          return Effect.die(unavailable("colleague group hand-off"))
        }),
      ),
  }


  const ensureOnHost = (request: LocalModelManager.ModelRequest, overrides?: ConfigLocalModelCatalog.Info) =>
    Effect.tryPromise({
      try: (signal) => capabilities.localModel("ensure", [request, overrides], signal),
      catch: (cause) => new LocalModelManager.UnavailableError({ message: String(cause).slice(0, 300) }),
    }).pipe(
      Effect.flatMap((reply) =>
        reply.outcome === "ok"
          ? Effect.void
          : Effect.fail(
              new LocalModelManager.UnavailableError({
                message: reply.reason ?? `the host could not start the local model (${reply.outcome})`,
              }),
            ),
      ),
    )
  const hostOnly: LocalModel.Status = {
    supported: false,
    platform: `${process.platform}-${process.arch}`,
    profiles: [],
    stage: "idle",
    recommendedContext: 65_536,
    message: "The managed local model is controlled by the host process; a session can only ask for it to be running.",
  }
  const localModel: LocalModelManager.Interface = {
    status: () => Effect.succeed(hostOnly),
    install: () => Effect.succeed(hostOnly),
    ensure: ensureOnHost,
    stop: () => Effect.succeed(hostOnly),
  }

  const driveStateOp = (op: SessionWorkerProtocol.DriveStateOp, args: ReadonlyArray<unknown>) =>
    Effect.tryPromise({
      try: () => capabilities.driveState(op, args),
      catch: (cause) => new Error(String(cause).slice(0, 300)),
    }).pipe(
      Effect.flatMap((reply) =>
        reply.outcome === "ok"
          ? Effect.succeed(reply.value)
          : Effect.fail(new Error(reply.reason ?? `drive state ${op} ${reply.outcome}`)),
      ),
    )
  const driveState: SessionDriveState.Interface = {
    load: (sessionID) =>
      driveStateOp("load", []).pipe(
        Effect.map((value) => SessionDriveState.decode(value) ?? SessionDriveState.empty),
        Effect.catch(() => Effect.succeed(SessionDriveState.empty)),
        Effect.tap((snapshot) =>
          Log.event("session.drive.hydrated", {
            "session.id": sessionID,
            "drive.opened": snapshot.opened.length,
            "drive.barren": snapshot.barren?.barren ?? 0,
          }),
        ),
      ),
    save: (_sessionID, snapshot) =>
      driveStateOp("save", [snapshot]).pipe(
        Effect.map(() => undefined),
        Effect.ignore,
      ),
    withSession: (_sessionID, effect) => effect,
    pin: () => Effect.void,
    unpin: () => Effect.void,
  }

  const projects: WorkProjects.Interface = {
    execute: (command) =>
      Effect.tryPromise({
        try: (signal) => capabilities.projects(command, signal),
        catch: () =>
          new WorkProjects.Error({
            message: "Could not reach the project service. Retry when the connection recovers.",
          }),
      }).pipe(
        Effect.flatMap((reply) =>
          reply.outcome === "ok" && reply.snapshot
            ? Effect.succeed(reply.snapshot)
            : Effect.fail(new WorkProjects.Error({ message: reply.reason ?? "This project operation was rejected." })),
        ),
      ),
  }
  const link = SessionWorkerLinkBridge.remote((op, args) => capabilities.link(op, args))
  return { events, access, scheduler, colleague, localModel, driveState, projects, link }
}

export function replacements(capabilities: SessionWorkerCapabilities.Capabilities): LayerNode.Replacements {
  const services = make(capabilities)
  return [
    [
      WorkProjects.node,
      makeGlobalNode({
        service: WorkProjects.Service,
        layer: Layer.succeed(WorkProjects.Service, services.projects),
        deps: [],
      }),
    ],
    [
      EventV2.node,
      makeGlobalNode({ service: EventV2.Service, layer: Layer.succeed(EventV2.Service, services.events), deps: [] }),
    ],
    [
      Access.node,
      makeLocationNode({
        service: Access.Service,
        layer: Layer.succeed(Access.Service, services.access),
        deps: [],
      }),
    ],
    [
      ColleagueHandoff.node,
      makeLocationNode({
        service: ColleagueHandoff.Service,
        layer: Layer.succeed(ColleagueHandoff.Service, services.colleague),
        deps: [],
      }),
    ],
    [
      SessionScheduler.node,
      makeGlobalNode({
        service: SessionScheduler.Service,
        layer: Layer.succeed(SessionScheduler.Service, services.scheduler),
        deps: [],
      }),
    ],
    [
      LocalModelManager.node,
      makeGlobalNode({
        service: LocalModelManager.Service,
        layer: Layer.succeed(LocalModelManager.Service, services.localModel),
        deps: [],
      }),
    ],
    [
      SessionDriveState.node,
      makeGlobalNode({
        service: SessionDriveState.Service,
        layer: Layer.succeed(SessionDriveState.Service, services.driveState),
        deps: [],
      }),
    ],
    [
      DeviceLinkRegistry.bridgeNode,
      makeGlobalNode({
        service: DeviceLink.Service,
        layer: Layer.succeed(DeviceLink.Service, services.link),
        deps: [],
      }),
    ],
  ]
}
