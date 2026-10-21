import { Schema } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/unstable/httpapi"
import { Authorization } from "../middleware/authorization"
import { WorkspaceRoutingQuery } from "../middleware/workspace-routing"
import { described } from "./metadata"

export const LoadedPlugin = Schema.Struct({
  id: Schema.String,
  capabilities: Schema.optional(Schema.Array(Schema.String)),
  source: Schema.Literals(["internal", "external"]),
})

export const PluginApi = HttpApi.make("plugin").add(
  HttpApiGroup.make("plugin")
    .add(
      HttpApiEndpoint.get("list", "/api/plugin", {
        query: WorkspaceRoutingQuery,
        success: described(
          Schema.Array(LoadedPlugin),
          "Every plugin currently loaded, with the capabilities it declared — a claim, not a grant",
        ),
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "plugin.list",
          summary: "List loaded plugins",
          description:
            "What is loaded and what each one declared it needs. Declarations from external plugins are unverified claims: the plugin contract is not a gate.",
        }),
      ),
    )
    .annotateMerge(
      OpenApi.annotations({
        title: "plugin",
        description: "Loaded plugins and their declared capabilities, for the Developer-mode Debug app.",
      }),
    )
    .middleware(Authorization),
)
