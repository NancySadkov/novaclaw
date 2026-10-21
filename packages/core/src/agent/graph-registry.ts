export * as GraphRegistry from "./graph-registry"

import { Effect, Option, Scope } from "effect"
import { Database } from "../database/database"


export type Graph = object

export const current: Effect.Effect<Graph | undefined> = Effect.map(Effect.serviceOption(Database.Service), (found) =>
  Option.isSome(found) ? (found.value.db as Graph) : undefined,
)

export interface Registry<Entry> {
  readonly register: (entry: Entry) => Effect.Effect<void, never, Scope.Scope>
  readonly entries: (graph: Graph | undefined) => readonly Entry[]
  readonly visible: Effect.Effect<readonly Entry[]>
}

export const make = <Entry>(): Registry<Entry> => {
  const byGraph = new WeakMap<Graph, Set<Entry>>()
  const unowned = new Set<Entry>()

  const bucket = (graph: Graph | undefined): Set<Entry> => {
    if (graph === undefined) return unowned
    const found = byGraph.get(graph)
    if (found !== undefined) return found
    const fresh = new Set<Entry>()
    byGraph.set(graph, fresh)
    return fresh
  }

  const entries = (graph: Graph | undefined): readonly Entry[] =>
    graph === undefined ? [...unowned] : [...(byGraph.get(graph) ?? []), ...unowned]

  return {
    register: (entry) =>
      Effect.acquireRelease(
        Effect.map(current, (graph) => {
          const set = bucket(graph)
          set.add(entry)
          return { set, entry }
        }),
        ({ set, entry: added }) => Effect.sync(() => void set.delete(added)),
      ).pipe(Effect.asVoid),
    entries,
    visible: Effect.map(current, entries),
  }
}
