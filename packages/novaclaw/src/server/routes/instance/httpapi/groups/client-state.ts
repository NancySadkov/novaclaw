import { Schema } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/unstable/httpapi"
import { InvalidRequestError } from "../errors"
import { Authorization } from "../middleware/authorization"
import { described } from "./metadata"

export const ClientStatePaths = {
  scope: "/api/client-state/:scope",
  entry: "/api/client-state/:scope/:key",
} as const

const ScopeParams = Schema.Struct({ scope: Schema.String })
const EntryParams = Schema.Struct({ scope: Schema.String, key: Schema.String })

export const ClientStateApi = HttpApi.make("clientState").add(
  HttpApiGroup.make("clientState")
    .add(
      HttpApiEndpoint.get("clientStateRead", ClientStatePaths.scope, {
        params: ScopeParams,
        success: described(Schema.Record(Schema.String, Schema.String), "Every key the client stored under this scope"),
        error: InvalidRequestError,
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "clientState.read",
          summary: "Read the client's state",
          description:
            "The NovaClaw client keeps nothing between sessions on its own machine: its settings, layout, tabs, known instances and home-screen shortcuts live here, on the home server it connects to first. One request returns a whole scope.",
        }),
      ),
      HttpApiEndpoint.put("clientStateWrite", ClientStatePaths.entry, {
        params: EntryParams,
        payload: Schema.Struct({ value: Schema.String }),
        success: described(Schema.Boolean, "Stored"),
        error: InvalidRequestError,
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "clientState.write",
          summary: "Store one client value",
          description: "Replaces the value under scope and key. Values are opaque text, at most 4 MB each.",
        }),
      ),
      HttpApiEndpoint.delete("clientStateRemove", ClientStatePaths.entry, {
        params: EntryParams,
        success: described(Schema.Boolean, "Removed, or was never there"),
        error: InvalidRequestError,
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "clientState.remove",
          summary: "Forget one client value",
          description: "Removes the value under scope and key.",
        }),
      ),
    )
    .annotateMerge(
      OpenApi.annotations({
        title: "clientState",
        description: "State the client would otherwise keep on its own disk, kept on its home server instead.",
      }),
    )
    .middleware(Authorization),
)
