export * as PluginPromise from "./promise"

import { define, type Plugin as EffectPlugin } from "@novaclaw/plugin/v2/effect"
import type { Plugin, PluginContext, Registration } from "@novaclaw/plugin/v2/promise"
import { Effect, Scope } from "effect"

type HostRegistration = { readonly dispose: Effect.Effect<void> }

export function fromPromise(plugin: Plugin): EffectPlugin {
  return define({
    id: plugin.id,
    effect: (host) =>
      Effect.gen(function* () {
        const scope = yield* Scope.Scope
        const context = yield* Effect.context<Scope.Scope>()

        const register = (effect: Effect.Effect<HostRegistration, never, Scope.Scope>): Promise<Registration> =>
          Effect.runPromiseWith(context)(Scope.provide(scope)(effect)).then((registration) => ({
            dispose: () => Effect.runPromiseWith(context)(registration.dispose),
          }))

        const run = (effect: Effect.Effect<void>) => Effect.runPromiseWith(context)(effect)

        const transform =
          <Draft>(domain: {
            transform: (
              callback: (draft: Draft) => Effect.Effect<void> | void,
            ) => Effect.Effect<HostRegistration, never, Scope.Scope>
          }) =>
          (callback: (draft: Draft) => Promise<void> | void) =>
            register(domain.transform((draft) => Effect.promise(() => Promise.resolve(callback(draft)))))

        const declare =
          <Item>(domain: {
            declare: (items: readonly Item[]) => Effect.Effect<HostRegistration, never, Scope.Scope>
          }) =>
          (items: readonly Item[]) =>
            register(domain.declare(items))

        const context2: PluginContext = {
          options: host.options,
          agent: {
            declare: declare(host.agent),
            reload: () => run(host.agent.reload()),
          },
          app: {
            declare: (items) => register(host.app.declare(items)),
          },
          catalog: {
            declare: declare(host.catalog),
            reload: () => run(host.catalog.reload()),
          },
          command: {
            declare: declare(host.command),
            reload: () => run(host.command.reload()),
          },
          event: {
            subscribe: (type, handler) =>
              register(host.event.subscribe(type, (event) => Effect.promise(() => handler(event)))),
          },
          integration: {
            transform: transform(host.integration),
            reload: () => run(host.integration.reload()),
            connection: {
              active: (id) => Effect.runPromiseWith(context)(host.integration.connection.active(id)),
              resolve: (connection) => Effect.runPromiseWith(context)(host.integration.connection.resolve(connection)),
            },
          },
          plugin: {
            add: (input) => {
              const child = fromPromise(input)
              return run(host.plugin.add(child))
            },
            remove: (id) => run(host.plugin.remove(id)),
          },
          reference: {
            declare: declare(host.reference),
            reload: () => run(host.reference.reload()),
          },
          tool: {
            register: (name, definition) => register(host.tool.register(name, definition)),
          },
        }

        yield* Effect.promise(() => Promise.resolve(plugin.setup(context2)))
      }),
  })
}
