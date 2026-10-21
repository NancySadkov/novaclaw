export * as PluginHost from "./host"

import type { EventMap, EventType, HostPluginContext as Interface } from "@novaclaw/plugin/v2/effect"
import { EventManifest } from "@novaclaw/schema/event-manifest"
import { Log } from "@novaclaw/schema/log"
import { Cause, Effect, Queue, Schema, Scope, Stream } from "effect"
import { AgentV2 } from "../agent"
import { Catalog } from "../catalog"
import { CommandV2 } from "../command"
import { Credential } from "../credential"
import { EventV2 } from "../event"
import { Integration } from "../integration"
import { Location } from "../location"
import { ModelV2 } from "../model"
import { PluginV2 } from "../plugin"
import { ProviderV2 } from "../provider"
import { Reference } from "../reference"
import type { DeepMutable } from "../schema"
import { PluginTools } from "../tool/plugin-tools"
import { AppRegistry } from "../app-registry"
import { AppEvent } from "@novaclaw/schema/app-event"

const mutable = <T>(value: T) => value as DeepMutable<T>

const eventBufferCapacity = 256

type PublicEvent = EventMap[EventType]

const isolate = (type: string, event: PublicEvent, handler: (event: PublicEvent) => Effect.Effect<void>) =>
  Effect.suspend(() => handler(event)).pipe(
    Effect.catchCauseIf(
      (cause) => !Cause.hasInterrupts(cause),
      (cause) =>
        Log.event("plugin.event.delivery.failed", {
          "plugin.event.type": type,
          "plugin.event.id": event.id,
          "plugin.cause": Log.fault(cause),
        }),
    ),
  )

const subscribeEvents = Effect.fn("PluginHost.event.subscribe")(function* (
  events: EventV2.Interface,
  directory: string,
  type: string,
  handler: (event: PublicEvent) => Effect.Effect<void>,
) {
  if (EventManifest.Latest.get(type) === undefined) {
    yield* Log.event("plugin.event.subscription.unsupported", { "plugin.event.type": type })
  }

  const scope = yield* Scope.Scope
  const queue = yield* Queue.dropping<PublicEvent>(eventBufferCapacity)
  let active = true

  const unsubscribe = yield* events.listen((payload) => {
    if (!active) return Effect.void
    if (payload.type !== type) return Effect.void
    if (payload.location !== undefined && payload.location.directory !== directory) return Effect.void
    const event = { id: payload.id, type: payload.type, properties: payload.data } as PublicEvent
    return Queue.offer(queue, event).pipe(
      Effect.flatMap((accepted) =>
        accepted
          ? Effect.void
          : Log.event("plugin.event.dropped", {
              "plugin.event.type": type,
              "plugin.event.id": payload.id,
              "plugin.event.capacity": eventBufferCapacity,
            }),
      ),
    )
  })

  const stop = Effect.suspend(() => {
    if (!active) return Effect.void
    active = false
    return unsubscribe.pipe(Effect.andThen(Queue.shutdown(queue)), Effect.asVoid)
  })

  yield* Stream.fromQueue(queue).pipe(
    Stream.runForEach((event) => isolate(type, event, handler)),
    Effect.catchCauseIf(
      (cause) => !Cause.hasInterrupts(cause),
      (cause) =>
        Log.event("plugin.event.subscription.stopped", {
          "plugin.event.type": type,
          "plugin.cause": Log.fault(cause),
        }),
    ),
    Effect.forkIn(scope),
  )

  yield* Scope.addFinalizer(scope, stop)
  return { dispose: stop }
})

export const make = Effect.fn("PluginHost.make")(function* (
  plugin: PluginV2.Interface,
  options: { readonly app?: AppRegistry.Options } = {},
) {
  const agents = yield* AgentV2.Service
  const catalog = yield* Catalog.Service
  const commands = yield* CommandV2.Service
  const events = yield* EventV2.Service
  const integration = yield* Integration.Service
  const location = yield* Location.Service
  const reference = yield* Reference.Service
  const pluginTools = yield* PluginTools.Service

  const host: Interface = {
    options: {},
    app: {
      declare: (items) =>
        Effect.gen(function* () {
          const saved = yield* Effect.forEach(items, (item) =>
            Effect.tryPromise(() =>
              AppRegistry.saveApp({
                id: item.id,
                title: item.title,
                icon: item.icon,
                accent: item.accent,
                subtitle: item.subtitle,
                open: item.open,
                source: "plugin",
              }, options.app),
            ),
          )
          for (const manifest of saved)
            yield* events.publish(AppEvent.Registered, { id: manifest.id, title: manifest.title }).pipe(Effect.ignore)
          return { dispose: Effect.void }
        }).pipe(Effect.orDie),
    },
    agent: {
      reload: agents.reload,
      declare: (items) =>
        agents.transform((draft) => {
          for (const item of items) {
            const id = AgentV2.ID.make(item.id)
            if (item.remove) {
              draft.remove(id)
              continue
            }
            draft.update(id, (agent) => {
              if (item.set) Object.assign(agent, item.set)
              for (const [key, values] of Object.entries(item.append ?? {})) {
                if (!Array.isArray(values)) continue
                const target = (agent as unknown as Record<string, unknown>)[key]
                if (Array.isArray(target)) target.push(...values)
                else (agent as unknown as Record<string, unknown>)[key] = [...values]
              }
            })
          }
        }),
      transform: (callback) =>
        agents.transform((draft) =>
          callback({
            list: () => mutable(draft.list()),
            get: (id) => mutable(draft.get(AgentV2.ID.make(id))),
            default: (id) => draft.default(id === undefined ? undefined : AgentV2.ID.make(id)),
            update: (id, update) => draft.update(AgentV2.ID.make(id), update),
            remove: (id) => draft.remove(AgentV2.ID.make(id)),
          }),
        ),
    },
    catalog: {
      reload: catalog.reload,
      declare: (items) =>
        catalog.transform((draft) => {
          const patch = (target: Record<string, unknown>, item: { set?: object; append?: object }) => {
            if (item.set) Object.assign(target, item.set)
            for (const [key, values] of Object.entries(item.append ?? {})) {
              if (!Array.isArray(values)) continue
              const current = target[key]
              if (Array.isArray(current)) current.push(...values)
              else target[key] = [...values]
            }
          }
          for (const item of items) {
            if (item.kind === "default-model") {
              draft.model.default.set(ProviderV2.ID.make(item.provider), ModelV2.ID.make(item.id))
              continue
            }
            if (item.kind === "provider") {
              const id = ProviderV2.ID.make(item.id)
              if (item.remove) draft.provider.remove(id)
              else draft.provider.update(id, (provider) => patch(provider as unknown as Record<string, unknown>, item))
              continue
            }
            const provider = ProviderV2.ID.make(item.provider)
            const model = ModelV2.ID.make(item.id)
            if (item.remove) draft.model.remove(provider, model)
            else draft.model.update(provider, model, (m) => patch(m as unknown as Record<string, unknown>, item))
          }
        }),
      transform: (callback) =>
        catalog.transform((draft) =>
          callback({
            provider: {
              list: () => mutable(draft.provider.list()),
              get: (id) => mutable(draft.provider.get(ProviderV2.ID.make(id))),
              update: (id, update) => draft.provider.update(ProviderV2.ID.make(id), update),
              remove: (id) => draft.provider.remove(ProviderV2.ID.make(id)),
            },
            model: {
              get: (providerID, modelID) =>
                mutable(draft.model.get(ProviderV2.ID.make(providerID), ModelV2.ID.make(modelID))),
              update: (providerID, modelID, update) =>
                draft.model.update(ProviderV2.ID.make(providerID), ModelV2.ID.make(modelID), update),
              remove: (providerID, modelID) =>
                draft.model.remove(ProviderV2.ID.make(providerID), ModelV2.ID.make(modelID)),
              default: {
                get: draft.model.default.get,
                set: (providerID, modelID) =>
                  draft.model.default.set(ProviderV2.ID.make(providerID), ModelV2.ID.make(modelID)),
              },
            },
            credential: {
              set: (credentials) => draft.credential.set(credentials),
            },
          }),
        ),
    },
    command: {
      reload: commands.reload,
      declare: (items) =>
        commands.transform((draft) => {
          for (const item of items) {
            if (item.remove) {
              draft.remove(item.id)
              continue
            }
            draft.update(item.id, (command) => {
              if (item.set) Object.assign(command, item.set)
              for (const [key, values] of Object.entries(item.append ?? {})) {
                if (!Array.isArray(values)) continue
                const target = (command as unknown as Record<string, unknown>)[key]
                if (Array.isArray(target)) target.push(...values)
                else (command as unknown as Record<string, unknown>)[key] = [...values]
              }
            })
          }
        }),
      transform: commands.transform,
    },
    event: {
      subscribe: (type, handler) =>
        subscribeEvents(events, location.directory, type, handler as (event: PublicEvent) => Effect.Effect<void>),
    },
    integration: {
      reload: integration.reload,
      connection: {
        active: (id) => integration.connection.active(Integration.ID.make(id)),
        resolve: (connection) =>
          integration.connection.resolve(
            connection.type === "credential" ? { ...connection, id: Credential.ID.make(connection.id) } : connection,
          ),
      },
      transform: (callback) =>
        integration.transform((draft) =>
          callback({
            list: () => mutable(draft.list()),
            get: (id) => mutable(draft.get(Integration.ID.make(id))),
            update: (id, update) => draft.update(Integration.ID.make(id), update),
            remove: (id) => draft.remove(Integration.ID.make(id)),
            method: {
              list: (id) => mutable(draft.method.list(Integration.ID.make(id))),
              update: (input) => {
                if ("authorize" in input) {
                  const methodID = Integration.MethodID.make(input.method.id)
                  const refresh = input.refresh
                  draft.method.update({
                    integrationID: Integration.ID.make(input.integrationID),
                    method: { ...input.method, id: methodID },
                    authorize: (inputs) =>
                      input.authorize(inputs).pipe(
                        Effect.map((authorization) => {
                          if (authorization.mode === "auto") {
                            return {
                              ...authorization,
                              callback: authorization.callback.pipe(
                                Effect.map((credential) =>
                                  Credential.OAuth.make({
                                    ...credential,
                                    methodID: Integration.MethodID.make(credential.methodID),
                                  }),
                                ),
                              ),
                            }
                          }
                          return {
                            ...authorization,
                            callback: (code: string) =>
                              authorization.callback(code).pipe(
                                Effect.map((credential) =>
                                  Credential.OAuth.make({
                                    ...credential,
                                    methodID: Integration.MethodID.make(credential.methodID),
                                  }),
                                ),
                              ),
                          }
                        }),
                      ),
                    ...(refresh
                      ? {
                          refresh: (value: Credential.OAuth) =>
                            refresh(value).pipe(
                              Effect.map((next) =>
                                Credential.OAuth.make({
                                  ...next,
                                  methodID: Integration.MethodID.make(next.methodID),
                                }),
                              ),
                            ),
                        }
                      : {}),
                    ...(input.label ? { label: input.label } : {}),
                  })
                  return
                }
                if (input.method.type === "env") {
                  draft.method.update({
                    integrationID: Integration.ID.make(input.integrationID),
                    method: { type: "env", names: input.method.names },
                  })
                  return
                }
                draft.method.update({
                  integrationID: Integration.ID.make(input.integrationID),
                  method: { type: "key", label: input.method.label },
                })
              },
              remove: (id, method) =>
                draft.method.remove(Integration.ID.make(id), Schema.decodeUnknownSync(Integration.Method)(method)),
            },
          }),
        ),
    },
    plugin: {
      add: (input) =>
        plugin.add(PluginV2.ID.make(input.id), input.effect, {
          capabilities: input.capabilities,
          source: "external",
        }),
      remove: (id) => plugin.remove(PluginV2.ID.make(id)),
    },
    reference: {
      reload: reference.reload,
      declare: (items) =>
        reference.transform((draft) => {
          for (const item of items) {
            if ("remove" in item) draft.remove(item.name)
            else draft.add(item.name, Schema.decodeUnknownSync(Reference.Source)(item.source))
          }
        }),
      transform: (callback) =>
        reference.transform((draft) =>
          callback({
            add: (name, source) => draft.add(name, Schema.decodeUnknownSync(Reference.Source)(source)),
            remove: draft.remove,
            list: draft.list,
          }),
        ),
    },
    tool: {
      register: (name, definition) => pluginTools.register(name, definition),
    },
  }
  return host
})
