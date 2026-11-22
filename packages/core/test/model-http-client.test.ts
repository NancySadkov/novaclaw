import { expect, test } from "bun:test"
import { Effect } from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/unstable/http"
import { LayerNodePlatform } from "../src/effect/app-node-platform"

test("model requests switch off fetch's own 300 s timeout, so a long cold prefill is not cut", async () => {
  let seen: RequestInit | undefined
  const recordingFetch = ((_input: RequestInfo | URL, init?: RequestInit) => {
    seen = init
    return Promise.resolve(new Response("ok"))
  }) as typeof fetch
  await Effect.runPromise(
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient
      yield* client.execute(HttpClientRequest.get("http://127.0.0.1:9/"))
    }).pipe(
      Effect.provide(LayerNodePlatform.runtimeWithoutFetchTimeouts),
      Effect.provideService(FetchHttpClient.Fetch, recordingFetch),
    ),
  )
  expect((seen as { readonly timeout?: unknown } | undefined)?.timeout).toBe(false)
})
