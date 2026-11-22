import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem"
import * as NodePath from "@effect/platform-node/NodePath"
import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient"
import { LLMClient, RequestExecutor } from "@novaclaw/llm/route"
import { Effect, FileSystem, Layer, Path } from "effect"
import { FetchHttpClient } from "effect/unstable/http"
import { HttpClient } from "effect/unstable/http"
import { Offline } from "../offline"
import { makeGlobalNode } from "./app-node"

export const filesystem = makeGlobalNode({ service: FileSystem.FileSystem, layer: NodeFileSystem.layer, deps: [] })
export const path = makeGlobalNode({ service: Path.Path, layer: NodePath.layer, deps: [] })

export const httpClient = makeGlobalNode({
  service: HttpClient.HttpClient,
  layer: Layer.effect(
    HttpClient.HttpClient,
    Effect.gen(function* () {
      const offline = yield* Offline.Service
      const base = yield* HttpClient.HttpClient
      return Offline.guard(base, offline)
    }),
  ).pipe(Layer.provide(FetchHttpClient.layer)),
  deps: [Offline.node],
})
export const runtimeWithoutFetchTimeouts: Layer.Layer<HttpClient.HttpClient> =
  typeof (globalThis as { readonly Bun?: unknown }).Bun !== "undefined"
    ? FetchHttpClient.layer.pipe(
        Layer.provide(Layer.succeed(FetchHttpClient.RequestInit, { timeout: false } as globalThis.RequestInit)),
      )
    : NodeHttpClient.layerNodeHttp

const modelHttpClient = Layer.effect(
  HttpClient.HttpClient,
  Effect.gen(function* () {
    const offline = yield* Offline.Service
    const base = yield* HttpClient.HttpClient
    return Offline.guard(base, offline)
  }),
).pipe(Layer.provide(runtimeWithoutFetchTimeouts))

export const requestExecutor = makeGlobalNode({
  service: RequestExecutor.Service,
  layer: RequestExecutor.layer.pipe(Layer.provide(modelHttpClient)),
  deps: [Offline.node],
})
export const llmClient = makeGlobalNode({ service: LLMClient.Service, layer: LLMClient.layer, deps: [requestExecutor] })

export * as LayerNodePlatform from "./app-node-platform"
