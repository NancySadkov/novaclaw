import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/unstable/httpapi"


export const AppGroup = HttpApiGroup.make("server.app")
  .add(
    HttpApiEndpoint.delete("app.remove", "/api/app/:id", {
      params: { id: Schema.String },
      success: HttpApiSchema.NoContent,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.app.remove",
        summary: "Remove a home app",
        description:
          "Delete a contributed home-app manifest by id. Built-in tiles are not manifests and are unaffected; " +
          "deleting an id that does not exist succeeds, so the call is idempotent.",
      }),
    ),
  )
  .annotateMerge(
    OpenApi.annotations({
      title: "home apps",
      description: "Launcher tiles an agent or a plugin contributed. Instance-global; built-in tiles are code.",
    }),
  )
