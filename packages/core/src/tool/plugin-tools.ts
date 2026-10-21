export * as PluginTools from "./plugin-tools"

import type { ToolDefinition } from "@novaclaw/plugin/tool"
import { Context, Effect, Layer, Scope } from "effect"
import { makeLocationNode } from "../effect/app-node"
import type { State } from "../state"
import { validateName } from "./tool"


export interface Entry {
  readonly identity: object
  readonly definition: ToolDefinition
}

export interface Interface {
  readonly register: (name: string, definition: ToolDefinition) => Effect.Effect<State.Registration, never, Scope.Scope>
  readonly entries: () => Effect.Effect<ReadonlyMap<string, Entry>>
}

export class Service extends Context.Service<Service, Interface>()("@novaclaw/v2/PluginTools") {}

export const layer = Layer.sync(Service, () => {
  const stacks = new Map<string, Entry[]>()

  const register: Interface["register"] = Effect.fn("PluginTools.register")(function* (name, definition) {
    yield* validateName(name).pipe(Effect.orDie)
    const entry: Entry = { identity: {}, definition }
    stacks.set(name, [...(stacks.get(name) ?? []), entry])
    let active = true
    const dispose = Effect.sync(() => {
      if (!active) return
      active = false
      const rest = (stacks.get(name) ?? []).filter((item) => item !== entry)
      if (rest.length > 0) stacks.set(name, rest)
      else stacks.delete(name)
    })
    const scope = yield* Scope.Scope
    yield* Scope.addFinalizer(scope, dispose)
    return { dispose }
  })

  const entries: Interface["entries"] = () =>
    Effect.sync(() => {
      const result = new Map<string, Entry>()
      for (const [name, stack] of stacks) {
        const top = stack.at(-1)
        if (top) result.set(name, top)
      }
      return result
    })

  return Service.of({ register, entries })
})

export const node = makeLocationNode({ service: Service, layer, deps: [] })
