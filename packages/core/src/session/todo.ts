export * as SessionTodo from "./todo"

import { and, asc, eq } from "drizzle-orm"
import { Context, Effect, Layer, Schema } from "effect"
import { SessionTodo } from "@novaclaw/schema/session-todo"
import { Database } from "../database/database"
import { makeLocationNode } from "../effect/app-node"
import { EventV2 } from "../event"
import { SessionSchema } from "./schema"
import { SessionComponentTable, TodoTable } from "./sql"
import { SessionComponentRegistry } from "./component-registry"

export const Info = SessionTodo.Info
export type Info = typeof Info.Type
export const Event = SessionTodo.Event

export interface Interface {
  readonly update: (input: {
    readonly sessionID: SessionSchema.ID
    readonly todos: ReadonlyArray<Info>
  }) => Effect.Effect<void>
  readonly get: (sessionID: SessionSchema.ID) => Effect.Effect<ReadonlyArray<Info>>
}

export class Service extends Context.Service<Service, Interface>()("@novaclaw/v2/SessionTodo") {}

export const readTodos = (
  db: Database.Interface["db"],
  sessionID: SessionSchema.ID,
): Effect.Effect<ReadonlyArray<Info>> =>
  Effect.gen(function* () {
    const rows = yield* db
      .select({ value: SessionComponentTable.value })
      .from(SessionComponentTable)
      .where(and(eq(SessionComponentTable.session_id, sessionID), eq(SessionComponentTable.kind, "plan")))
      .orderBy(asc(SessionComponentTable.component_id))
      .all()
      .pipe(Effect.orDie)
    if (rows.length > 0)
      return rows.map(({ value }) => {
        const step = Schema.decodeUnknownSync(SessionComponentRegistry.PlanStep)(value)
        return {
          content: step.text,
          status: step.status,
          priority: step.priority ?? "medium",
          ...(step.started === undefined ? {} : { started: step.started }),
        }
      })

    return yield* db
      .select()
      .from(TodoTable)
      .where(eq(TodoTable.session_id, sessionID))
      .orderBy(asc(TodoTable.position))
      .all()
      .pipe(
        Effect.orDie,
        Effect.map((legacy) =>
          legacy.map((row) => ({ content: row.content, status: row.status, priority: row.priority })),
        ),
      )
  })

export const OPEN_STATUSES: ReadonlySet<string> = new Set(["pending", "in_progress"])

export const openItems = (todos: ReadonlyArray<Info>): ReadonlyArray<Info> =>
  todos.filter((todo) => OPEN_STATUSES.has(todo.status))

const STATUS_ORDER: Readonly<Record<string, number>> = {
  in_progress: 0,
  pending: 1,
  completed: 2,
  cancelled: 3,
}
const PRIORITY_ORDER: Readonly<Record<string, number>> = { high: 0, medium: 1, low: 2 }

const label = (value: string) => value.trim().toLowerCase().replaceAll("_", " ") || "unknown"

export const renderBoard = (todos: ReadonlyArray<Info>): string | undefined => {
  if (todos.length === 0) return undefined
  const lines = todos
    .map((todo, index) => ({ todo, index }))
    .toSorted(
      (left, right) =>
        (STATUS_ORDER[left.todo.status] ?? 4) - (STATUS_ORDER[right.todo.status] ?? 4) ||
        (PRIORITY_ORDER[left.todo.priority] ?? 3) - (PRIORITY_ORDER[right.todo.priority] ?? 3) ||
        left.index - right.index,
    )
    .map(
      ({ todo }) =>
        `- [${label(todo.status)}] ${todo.content.trim()} (${label(todo.priority)}${todo.started === undefined ? "" : `, started ${todo.started}`})`,
    )
  return ["Task checklist — set and cleared with `todowrite`:", ...lines].join("\n")
}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const { db } = yield* Database.Service
    const events = yield* EventV2.Service
    const components = yield* SessionComponentRegistry.Service

    const update = Effect.fn("SessionTodo.update")(function* (input: {
      readonly sessionID: SessionSchema.ID
      readonly todos: ReadonlyArray<Info>
    }) {
      yield* db.delete(TodoTable).where(eq(TodoTable.session_id, input.sessionID)).run().pipe(Effect.orDie)
      yield* components
        .replaceSet({
          sessionID: input.sessionID,
          kind: "plan",
          items: input.todos.map((todo, position) => ({
            id: SessionComponentRegistry.planComponentID(position),
            value: {
              position,
              text: todo.content,
              status: todo.status,
              priority: todo.priority,
              ...(todo.started === undefined ? {} : { started: todo.started }),
              verdict: null,
            },
          })),
        })
        .pipe(Effect.orDie)
      yield* events.publish(Event.Updated, input)
    })

    const get = Effect.fn("SessionTodo.get")(function* (sessionID: SessionSchema.ID) {
      return yield* readTodos(db, sessionID)
    })

    return Service.of({ update, get })
  }),
)

export const defaultLayer = layer.pipe(
  Layer.provide(EventV2.defaultLayer),
  Layer.provide(Database.defaultLayer),
  Layer.provide(SessionComponentRegistry.defaultLayer),
)

export const node = makeLocationNode({
  service: Service,
  layer,
  deps: [EventV2.node, Database.node, SessionComponentRegistry.node],
})
