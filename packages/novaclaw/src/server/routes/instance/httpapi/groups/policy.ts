import { Schema } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/unstable/httpapi"
import { Authorization } from "../middleware/authorization"
import { InstanceContextMiddleware } from "../middleware/instance-context"
import { WorkspaceRoutingMiddleware, WorkspaceRoutingQuery } from "../middleware/workspace-routing"
import { described } from "./metadata"


export const InstalledPolicy = Schema.Struct({
  id: Schema.String,
  describe: Schema.String,
  alwaysOn: Schema.Boolean,
  safetyCritical: Schema.Boolean,
  enabled: Schema.Boolean,
}).annotate({ identifier: "InstalledPolicy" })

export const PolicyState = Schema.Struct({
  installed: Schema.Array(InstalledPolicy),
  requested: Schema.Array(Schema.String),
  missing: Schema.Array(Schema.String),
  disabledButRequested: Schema.Array(Schema.String),
  file: Schema.optional(Schema.String),
}).annotate({ identifier: "PolicyState" })

export const PolicyApi = HttpApi.make("policy").add(
  HttpApiGroup.make("policy")
    .add(
      HttpApiEndpoint.get("list", "/api/policy", {
        query: WorkspaceRoutingQuery,
        success: described(
          PolicyState,
          "The pre-action policies installed here, and what the routed folder asks for",
        ),
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "policy.list",
          summary: "List installed pre-action policies",
          description:
            "Every installed policy with its own description, whether it runs by default, whether it fails " +
            "closed, and whether it is switched on — plus the ids this folder's novaclaw.json asks for and " +
            "any of those that are missing or switched off (either of which refuses every tool call here).",
        }),
      ),
    )
    .annotateMerge(
      OpenApi.annotations({
        title: "policy",
        description:
          "Typed pre-action policies: what is installed, what each one does, and what this folder asks for.",
      }),
    )
    // ⚠️ All three, in `experimental.ts`'s order. `InstanceContextMiddleware` is what puts the routed
    // DIRECTORY in scope — without it the handler's `InstanceState.context` dies with "InstanceRef
    // not provided" at runtime while everything typechecks, which is how this route first answered
    // 500 on every read.
    .middleware(InstanceContextMiddleware)
    .middleware(WorkspaceRoutingMiddleware)
    .middleware(Authorization),
)
