import { ProviderCatalogResult } from "@/provider/catalog-result"

import { Schema } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/unstable/httpapi"
import { Authorization } from "../middleware/authorization"
import { InstanceContextMiddleware } from "../middleware/instance-context"
import { WorkspaceRoutingMiddleware, WorkspaceRoutingQuery } from "../middleware/workspace-routing"
import { described } from "./metadata"
import { ConfigProviderPreset } from "@novaclaw/core/config/provider-preset"
import { ProviderV2 } from "@novaclaw/core/provider"

const root = "/provider"

export const ProbeResult = Schema.Struct({
  status: Schema.Union([
    Schema.Literal("ok"),
    Schema.Literal("unreachable"),
    Schema.Literal("auth"),
    Schema.Literal("model-missing"),
    Schema.Literal("no-url"),
    Schema.Literal("error"),
  ]),
  latencyMs: Schema.optional(Schema.Finite),
  discoveryLatencyMs: Schema.optional(Schema.Finite),
  completionLatencyMs: Schema.optional(Schema.Finite),
  completionAttempts: Schema.optional(Schema.Finite),
  completed: Schema.optional(Schema.Boolean),
  window: Schema.optional(Schema.Finite),
  limits: Schema.optional(
    Schema.Record(
      Schema.String,
      Schema.Struct({
        context: Schema.optional(Schema.Finite),
        output: Schema.optional(Schema.Finite),
      }),
    ),
  ),
  detail: Schema.optional(Schema.String),
  models: Schema.optional(Schema.Array(Schema.String)),
  baseURL: Schema.optional(Schema.String),
  capabilities: Schema.optional(
    Schema.Struct({
      choice: Schema.Literals(["native", "prompted", "chat-only", "unknown"]),
      rationale: Schema.String,
      outcomes: Schema.Record(
        Schema.String,
        Schema.Struct({
          kind: Schema.Literals(["supported", "unsupported", "unknown"]),
          fault: Schema.optional(
            Schema.Literals(["transport", "auth", "http", "malformed", "not-attempted", "budget"]),
          ),
          detail: Schema.optional(Schema.String),
        }),
      ),
    }),
  ),
})
export type ProbeResult = Schema.Schema.Type<typeof ProbeResult>

export const ProbePayload = Schema.Struct({
  modelID: Schema.optional(Schema.String),
  baseURL: Schema.optional(Schema.String),
  apiKey: Schema.optional(Schema.String),
  authStyle: Schema.optional(ConfigProviderPreset.AuthStyle),
  capabilities: Schema.optional(Schema.Boolean),
})
export type ProbePayload = Schema.Schema.Type<typeof ProbePayload>

export const ProviderApi = HttpApi.make("provider")
  .add(
    HttpApiGroup.make("provider")
      .add(
        HttpApiEndpoint.get("list", root, {
          query: WorkspaceRoutingQuery,
          success: described(ProviderCatalogResult.ListResult, "List of providers"),
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "provider.list",
            summary: "List providers",
            description: "Get a list of all available AI providers, including both available and connected ones.",
          }),
        ),
        HttpApiEndpoint.post("probe", `${root}/:providerID/probe`, {
          params: { providerID: ProviderV2.ID },
          query: WorkspaceRoutingQuery,
          payload: ProbePayload,
          success: described(ProbeResult, "Provider probe result"),
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "provider.probe",
            summary: "Probe a provider endpoint",
            description:
              "One-shot health probe: validates the provider URL, key, and (optionally) that a model is listed, in one GET /models round trip. Reports the server's honored context window where available. Pass capabilities:true to additionally negotiate what the endpoint can do — JSON mode, native tool calls, and prompted text tool calls — which costs three completions.",
          }),
        ),
        HttpApiEndpoint.get("presets", `${root}/presets`, {
          query: WorkspaceRoutingQuery,
          success: described(
            Schema.Record(Schema.String, ConfigProviderPreset.Info),
            "Provider import presets (builtins merged with config overrides)",
          ),
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "provider.presets",
            summary: "List provider import presets",
            description:
              "The effective provider-import preset catalog: built-in defaults merged field-wise with the `provider_presets` config key, so endpoint fixes applied at runtime (self-healing) are always reflected.",
          }),
        ),
      )
      .annotateMerge(
        OpenApi.annotations({
          title: "provider",
          description: "Experimental HttpApi provider routes.",
        }),
      )
      .middleware(InstanceContextMiddleware)
      .middleware(WorkspaceRoutingMiddleware)
      .middleware(Authorization),
  )
  .annotateMerge(
    OpenApi.annotations({
      title: "novaclaw experimental HttpApi",
      version: "0.0.1",
      description: "Experimental HttpApi surface for selected instance routes.",
    }),
  )
