import { Schema } from "effect"
import { RecipeOfficers } from "@novaclaw/schema/recipe-officer"
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/unstable/httpapi"
import { UnknownReason } from "@novaclaw/schema/unknown-reason"
import { InvalidRequestError } from "../errors"


const Recipe = Schema.Struct({
  version: Schema.Literal(1),
  officers: RecipeOfficers,
  slug: Schema.String,
  name: Schema.String,
  description: Schema.optional(Schema.String),
  prompt: Schema.String,
  assets: Schema.Array(Schema.String),
  builtin: Schema.Boolean,
  updatedAt: Schema.Finite,
}).annotate({ identifier: "Recipe.Info" })

const SaveInput = Schema.Struct({
  officers: Schema.optional(RecipeOfficers),
  slug: Schema.optional(Schema.String),
  name: Schema.String,
  description: Schema.optional(Schema.String),
  prompt: Schema.String,
}).annotate({ identifier: "Recipe.SaveInput" })

const NeedCheck = Schema.Struct({
  fact: Schema.String,
  status: Schema.Literals(["present", "absent", "unknown", "unreadable"]),
  looked: Schema.Array(Schema.String),
  found: Schema.optional(Schema.String),
}).annotate({ identifier: "Recipe.NeedCheck" })

const Source = Schema.Struct({
  slug: Schema.String,
  name: Schema.String,
  source: Schema.String,
  needs: Schema.Array(NeedCheck),
  produces: Schema.Array(Schema.String),
  collection: Schema.Struct({
    id: Schema.Literals(["examples", "mine"]),
    title: Schema.String,
    note: Schema.String,
  }),
}).annotate({ identifier: "Recipe.Source" })

const UpdateInput = Schema.Struct({
  officers: Schema.optional(RecipeOfficers),
  name: Schema.optional(Schema.String),
  description: Schema.optional(Schema.NullOr(Schema.String)),
  prompt: Schema.optional(Schema.String),
  needs: Schema.optional(Schema.Array(Schema.String)),
  produces: Schema.optional(Schema.Array(Schema.String)),
}).annotate({ identifier: "Recipe.UpdateInput" })

const ImportInput = Schema.Struct({
  source: Schema.String,
  slug: Schema.optional(Schema.String),
}).annotate({ identifier: "Recipe.ImportInput" })

const Archive = Schema.Uint8Array.pipe(HttpApiSchema.asUint8Array({ contentType: "application/zip" }))

const AssetFile = Schema.Struct({ path: Schema.String, bytes: Schema.Finite })
const AssetContent = Schema.Struct({
  path: Schema.String,
  content: Schema.String,
  encoding: Schema.Literals(["utf8", "base64"]),
})
const Launch = Schema.Struct({ kind: Schema.Literals(["html", "executable"]), path: Schema.String })
const Deployment = Schema.Struct({
  projectID: Schema.String,
  directory: Schema.String,
  manager: Schema.String,
  slug: Schema.String,
  name: Schema.String,
  description: Schema.optional(Schema.String),
  state: Schema.Literals(["deploying", "ready"]),
  sessionID: Schema.optional(Schema.String),
  launch: Schema.optional(Launch),
})
const LaunchResult = Schema.Struct({
  kind: Schema.Literals(["chat", "html", "console"]),
  sessionID: Schema.optional(Schema.String),
  url: Schema.optional(Schema.String),
  ptyID: Schema.optional(Schema.String),
})

export const hasRecipePreviewTicketURL = (url: URL): boolean =>
  /^\/api\/recipe-preview\/[^/]+\/[^/]+\/.+/.test(url.pathname)

const VerifyCheck = Schema.Struct({
  declared: Schema.String,
  outcome: Schema.Literals(["met", "unmet", "unknown"]),
  reason: Schema.optional(UnknownReason.Reason),
  path: Schema.optional(Schema.String),
  checked: Schema.String,
  bytes: Schema.optional(Schema.Finite),
}).annotate({ identifier: "Recipe.VerifyCheck" })

const VerifyResult = Schema.Struct({
  slug: Schema.String,
  name: Schema.String,
  directory: Schema.String,
  verdict: Schema.Literals(["working", "not-working", "not-available", "unknown"]),
  checks: Schema.Array(VerifyCheck),
  summary: Schema.String,
  at: Schema.Finite,
  cookState: Schema.optional(Schema.Literals(["ran", "blocked", "stopped"])),
}).annotate({ identifier: "Recipe.VerifyResult" })

export const RecipeGroup = HttpApiGroup.make("server.recipe")
  .add(
    HttpApiEndpoint.post("recipe.archivePreview", "/api/recipe/archive/preview", {
      payload: Archive,
      success: Schema.Struct({
        version: Schema.Literal(1),
        officers: RecipeOfficers,
        name: Schema.String,
        description: Schema.optional(Schema.String),
        prompt: Schema.String,
        assets: Schema.Array(Schema.String),
      }),
      error: InvalidRequestError,
    }).annotateMerge(
      OpenApi.annotations({ identifier: "v2.recipe.archivePreview", summary: "Preview a recipe archive" }),
    ),
  )
  .add(
    HttpApiEndpoint.get("recipe.deployedList", "/api/recipe/deployed", {
      success: Schema.Array(Deployment),
    }).annotateMerge(OpenApi.annotations({ identifier: "v2.recipe.deployedList", summary: "List deployed recipes" })),
  )
  .add(
    HttpApiEndpoint.delete("recipe.undeploy", "/api/recipe/deployed/:slug", {
      params: { slug: Schema.String },
      success: HttpApiSchema.NoContent,
      error: InvalidRequestError,
    }).annotateMerge(OpenApi.annotations({ identifier: "v2.recipe.undeploy", summary: "Undeploy a recipe" })),
  )
  .add(
    HttpApiEndpoint.post("recipe.deployedLaunch", "/api/recipe/deployed/:slug/launch", {
      params: { slug: Schema.String },
      success: LaunchResult,
      error: InvalidRequestError,
    }).annotateMerge(
      OpenApi.annotations({ identifier: "v2.recipe.deployedLaunch", summary: "Launch a deployed recipe" }),
    ),
  )
  .add(
    HttpApiEndpoint.get("recipe.deployedFile", "/api/recipe-preview/*", {
      success: Schema.Uint8Array.pipe(HttpApiSchema.asUint8Array()),
      error: InvalidRequestError,
    }).annotateMerge(
      OpenApi.annotations({ identifier: "v2.recipe.deployedFile", summary: "Read a deployed recipe file" }),
    ),
  )
  .add(
    HttpApiEndpoint.post("recipe.deploy", "/api/recipe/:slug/deploy", {
      params: { slug: Schema.String },
      payload: Schema.Struct({ directory: Schema.optional(Schema.String), model: Schema.optional(Schema.String) }),
      success: Deployment,
      error: InvalidRequestError,
    }).annotateMerge(OpenApi.annotations({ identifier: "v2.recipe.deploy", summary: "Deploy a recipe" })),
  )
  .add(
    HttpApiEndpoint.put("recipe.replaceSource", "/api/recipe/:slug/source", {
      params: { slug: Schema.String },
      payload: Schema.Struct({ source: Schema.String }),
      success: Recipe,
      error: InvalidRequestError,
    }).annotateMerge(OpenApi.annotations({ identifier: "v2.recipe.replaceSource", summary: "Replace recipe source" })),
  )
  .add(
    HttpApiEndpoint.get("recipe.assets", "/api/recipe/:slug/assets", {
      params: { slug: Schema.String },
      success: Schema.Array(AssetFile),
      error: InvalidRequestError,
    }).annotateMerge(OpenApi.annotations({ identifier: "v2.recipe.assets", summary: "List recipe assets" })),
  )
  .add(
    HttpApiEndpoint.get("recipe.assetRead", "/api/recipe/:slug/asset", {
      params: { slug: Schema.String },
      query: { path: Schema.String },
      success: AssetContent,
      error: InvalidRequestError,
    }).annotateMerge(OpenApi.annotations({ identifier: "v2.recipe.assetRead", summary: "Read a recipe asset" })),
  )
  .add(
    HttpApiEndpoint.put("recipe.assetWrite", "/api/recipe/:slug/asset", {
      params: { slug: Schema.String },
      payload: AssetContent,
      success: AssetContent,
      error: InvalidRequestError,
    }).annotateMerge(OpenApi.annotations({ identifier: "v2.recipe.assetWrite", summary: "Write a recipe asset" })),
  )
  .add(
    HttpApiEndpoint.delete("recipe.assetRemove", "/api/recipe/:slug/asset", {
      params: { slug: Schema.String },
      query: { path: Schema.String },
      success: HttpApiSchema.NoContent,
      error: InvalidRequestError,
    }).annotateMerge(OpenApi.annotations({ identifier: "v2.recipe.assetRemove", summary: "Remove a recipe asset" })),
  )
  .add(
    HttpApiEndpoint.get("recipe.list", "/api/recipe", { success: Schema.Array(Recipe) }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.recipe.list",
        summary: "List recipes",
        description: "Every recipe on this install, name-sorted. `builtin` marks the ones NovaClaw shipped.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.get("recipe.get", "/api/recipe/:slug", {
      params: { slug: Schema.String },
      success: Recipe,
      error: InvalidRequestError,
    }).annotateMerge(OpenApi.annotations({ identifier: "v2.recipe.get", summary: "Read one recipe" })),
  )
  .add(
    HttpApiEndpoint.get("recipe.source", "/api/recipe/:slug/source", {
      params: { slug: Schema.String },
      success: Source,
      error: InvalidRequestError,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.recipe.source",
        summary: "Read a recipe's file, and what it needs and produces",
        description:
          "The bytes of recipe.json exactly as they are on disk — the readable part of the folder — plus the " +
          "host-capability facts it declares checked against THIS machine, the artifacts a finished cook " +
          "should leave, and the shelf it is on. Read-only: the capability probe resolves names on PATH " +
          "and stats paths, and never runs a candidate.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.post("recipe.import", "/api/recipe/import", {
      payload: ImportInput,
      success: Recipe,
      error: InvalidRequestError,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.recipe.import",
        summary: "Store pasted recipe JSON without assets",
        description:
          "Writes the supplied file byte for byte under a free slug — never overwriting an existing " +
          "recipe. This paste convenience is explicitly asset-free; use the ZIP import for a complete folder.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.get("recipe.archive", "/api/recipe/:slug/archive", {
      params: { slug: Schema.String },
      success: Archive,
      error: InvalidRequestError,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.recipe.archive",
        summary: "Export a complete recipe folder",
        description: "Returns a standard ZIP containing recipe.json and every nested binary or text asset.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.post("recipe.archiveImport", "/api/recipe/archive", {
      query: { slug: Schema.optional(Schema.String) },
      payload: Archive,
      success: Recipe,
      error: InvalidRequestError,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.recipe.archiveImport",
        summary: "Import a complete recipe folder",
        description:
          "Validates a bounded standard ZIP, reserves a free slug, and commits recipe.json plus its asset tree atomically.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.patch("recipe.update", "/api/recipe/:slug", {
      params: { slug: Schema.String },
      payload: UpdateInput,
      success: Recipe,
      error: InvalidRequestError,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.recipe.update",
        summary: "Change some of a recipe's fields and nothing else",
        description:
          "Updates the requested JSON fields while preserving all other values, including extension fields. " +
          "Use this when changing one field; save accepts the complete editable recipe.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.post("recipe.save", "/api/recipe", {
      payload: SaveInput,
      success: Recipe,
      error: InvalidRequestError,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.recipe.save",
        summary: "Create or update a recipe",
        description: "Writes recipe.json. Omit `slug` to derive it from the name; pass it to update in place.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.post("recipe.duplicate", "/api/recipe/:slug/duplicate", {
      params: { slug: Schema.String },
      payload: Schema.Struct({}),
      success: Recipe,
      error: InvalidRequestError,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.recipe.duplicate",
        summary: "Copy a recipe",
        description:
          "Copies the folder and its assets under a free slug — the 'make it mine' move for a shipped recipe.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.delete("recipe.remove", "/api/recipe/:slug", {
      params: { slug: Schema.String },
      success: HttpApiSchema.NoContent,
    }).annotateMerge(
      OpenApi.annotations({ identifier: "v2.recipe.remove", summary: "Delete a recipe and its assets" }),
    ),
  )
  .add(
    HttpApiEndpoint.post("recipe.verify", "/api/recipe/:slug/verify", {
      params: { slug: Schema.String },
      payload: Schema.Struct({
        directory: Schema.String,
        model: Schema.optional(Schema.String),
        sessionID: Schema.optional(Schema.String),
      }),
      success: VerifyResult,
      error: InvalidRequestError,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.recipe.verify",
        summary: "Check what a cook actually produced",
        description:
          "Reads the work directory and reports, per artifact the recipe declares, whether it is there and " +
          "whether it is the shape its name implies. Deterministic and read-only: the harness looks at the " +
          "filesystem, so the verdict does not depend on what the model said about its own work. Runs " +
          "nothing and writes nothing, and may be called as often as you like.",
      }),
    ),
  )
  .annotateMerge(OpenApi.annotations({ title: "recipe", description: "Recipes — prompts + assets an agent cooks." }))
