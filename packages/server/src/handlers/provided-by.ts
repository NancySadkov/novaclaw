import type { Layer } from "effect"
import type { HttpRouter } from "effect/unstable/http"

type BuildTimeServices<Requirements> = Exclude<Requirements, HttpRouter.Request<string, unknown>>

export const providedBy =
  <Provided>(_environment: Layer.Layer<Provided, unknown, unknown>) =>
  <A, E, Requirements>(
    layer: Layer.Layer<A, E, Requirements> &
      ([BuildTimeServices<Requirements>] extends [Provided]
        ? unknown
        : { readonly "Missing services": Exclude<BuildTimeServices<Requirements>, Provided> }),
  ): Layer.Layer<A, E, never> =>
    layer as unknown as Layer.Layer<A, E, never>
