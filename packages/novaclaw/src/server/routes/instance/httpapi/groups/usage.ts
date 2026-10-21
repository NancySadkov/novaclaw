import { Schema } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/unstable/httpapi"
import { Authorization } from "../middleware/authorization"
import { InstanceContextMiddleware } from "../middleware/instance-context"
import { WorkspaceRoutingMiddleware, WorkspaceRoutingQuery } from "../middleware/workspace-routing"
import { described } from "./metadata"

const Tokens = Schema.Struct({
  input: Schema.Finite,
  output: Schema.Finite,
  reasoning: Schema.Finite,
  cache: Schema.Struct({ read: Schema.Finite, write: Schema.Finite }),
})

const ModelUsage = Schema.Struct({
  messages: Schema.Finite,
  tokens: Schema.Struct({
    input: Schema.Finite,
    output: Schema.Finite,
    reasoning: Schema.Finite,
    cache: Schema.Struct({ read: Schema.Finite, write: Schema.Finite }),
  }),
  cost: Schema.Finite,
  typical: Schema.Struct({
    outputTokensPerSecond: Schema.optional(Schema.Finite),
    promptTokensPerSecond: Schema.optional(Schema.Finite),
    timeToFirstTokenMs: Schema.optional(Schema.Finite),
  }),
  prefixCache: Schema.Struct({
    observations: Schema.Finite,
    expectedCachedTokens: Schema.Finite,
    matchedPrefixBytes: Schema.Finite,
    promptBytes: Schema.Finite,
  }),
})

export const UsageSummary = Schema.Struct({
  totalSessions: Schema.Finite,
  totalMessages: Schema.Finite,
  totalCost: Schema.Finite,
  totalTokens: Tokens,
  toolUsage: Schema.Record(Schema.String, Schema.Finite),
  modelUsage: Schema.Record(Schema.String, ModelUsage),
  dateRange: Schema.Struct({ earliest: Schema.Finite, latest: Schema.Finite }),
  days: Schema.Finite,
  costPerDay: Schema.Finite,
  tokensPerSession: Schema.Finite,
  medianTokensPerSession: Schema.Finite,
})

const UsageQuery = Schema.Struct({
  ...WorkspaceRoutingQuery.fields,
  days: Schema.optional(Schema.FiniteFromString),
  project: Schema.optional(Schema.String),
})

export const UsageApi = HttpApi.make("usage").add(
  HttpApiGroup.make("usage")
    .add(
      HttpApiEndpoint.get("summary", "/api/usage", {
        query: UsageQuery,
        success: described(
          UsageSummary,
          "Token, cost and tool usage across this instance's sessions, optionally windowed to the last N days",
        ),
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "usage.summary",
          summary: "Usage summary",
          description:
            "Roll up sessions, messages, cost, tokens, per-model and per-tool usage. Reads every session's message list, so it is a report rather than a hot path.",
        }),
      ),
    )
    /**
     * ⚠️ All three, in this order, and the first is why the route 500'd before it existed.
     * `InstanceState.context` reads `InstanceRef`, which `InstanceContextMiddleware` provides per
     * request from the routed workspace — a group that does not DECLARE the middleware never gets
     * it, and the handler dies with "InstanceRef not provided" rather than failing to compile. The
     * layer being registered in `server.ts` is necessary and not sufficient.
     */
    .middleware(InstanceContextMiddleware)
    .middleware(WorkspaceRoutingMiddleware)
    .middleware(Authorization)
    .annotateMerge(OpenApi.annotations({ title: "Usage" })),
)
