export * as SessionSpawner from "./spawner"

import { Context, DateTime, Effect, Layer } from "effect"
import { copySessionRecipes, storeRootIn } from "../adhoc-tools"
import { makeLocationNode } from "../effect/app-node"
import { Database } from "../database/database"
import { EventV2 } from "../event"
import { Global } from "../global"
import { ProjectV2 } from "../project"
import { Location } from "../location"
import { AgentV2 } from "../agent"
import { ModelV2 } from "../model"
import { createSessionRecord, OwnerRequiredError } from "../session"
import { SessionRunCoordinator } from "./run-coordinator"
import { SessionStore } from "./store"
import { SessionSchema } from "./schema"
import { SessionMessage } from "./message"
import { FileAttachment, Prompt } from "./prompt"
import { Log } from "@novaclaw/schema/log"


export interface SpawnInput {
  readonly parentID?: SessionSchema.ID
  readonly text: string
  readonly agent?: AgentV2.ID
  readonly model?: ModelV2.Ref
  readonly controlBinding?: string
  readonly type?: "interactive" | "sub-agent" | "goal-oriented"
  readonly priority?: number
  readonly permissionMode?: "plan" | "ask" | "surgical" | "bypass" | "yolo"
  readonly title?: string
  readonly metadata?: Record<string, unknown>
  readonly origin?: Prompt["origin"]
  readonly files?: readonly FileAttachment[]
}

export interface SpawnResult {
  readonly id: SessionSchema.ID
  readonly started: boolean
}

export interface Interface {
  readonly spawn: (input: SpawnInput) => Effect.Effect<SpawnResult, OwnerRequiredError>
}

export class Service extends Context.Service<Service, Interface>()("@novaclaw/v2/SessionSpawner") {}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const { db } = yield* Database.Service
    const events = yield* EventV2.Service
    const projects = yield* ProjectV2.Service
    const store = yield* SessionStore.Service
    const location = yield* Location.Service
    const wake = yield* SessionRunCoordinator.Wake
    const sessionStoreRoot = storeRootIn((yield* Global.Service).data)
    return Service.of({
      spawn: Effect.fn("SessionSpawner.spawn")(function* (input) {
        const parentID = input.parentID
        const openingPrompt = {
          messageID: SessionMessage.ID.create(),
          prompt: Prompt.fromUserMessage({
            text: input.text,
            ...(input.files === undefined ? {} : { files: input.files }),
            ...(input.origin === undefined ? {} : { origin: input.origin }),
          }),
          delivery: "queue" as const,
          timestamp: yield* DateTime.now,
        }
        const child = yield* createSessionRecord(
          { db, events, projects, store },
          {
            ...(parentID === undefined ? {} : { parentID }),
            agent: input.agent,
            model: input.model,
            controlBinding: input.controlBinding,
            type: input.type ?? "sub-agent",
            priority: input.priority,
            permissionMode: input.permissionMode,
            title: input.title,
            metadata: input.metadata,
            openingPrompt,
            location,
          },
        )
        if (parentID !== undefined)
          yield* Effect.tryPromise(() => copySessionRecipes(parentID, child.id, { root: sessionStoreRoot })).pipe(
            Effect.catch((cause) =>
              Log.event("session.adhoc.copy.failed", {
                "session.id": child.id,
                "session.cause": Log.fault(cause),
              }).pipe(Effect.as(0)),
            ),
          )
        const started = yield* wake.wake(child.id)
        return { id: child.id, started }
      }),
    })
  }),
)

export const node = makeLocationNode({
  service: Service,
  layer,
  deps: [
    Database.node,
    EventV2.node,
    ProjectV2.node,
    SessionStore.node,
    Location.node,
    SessionRunCoordinator.wakeNode,
    Global.node,
  ],
})
