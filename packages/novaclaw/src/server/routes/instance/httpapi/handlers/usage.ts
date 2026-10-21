import { UsageStats } from "@novaclaw/core/usage-stats"
import { InstanceState } from "@/effect/instance-state"
import { Effect } from "effect"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import { InstanceHttpApi } from "../api"

export const usageHandlers = HttpApiBuilder.group(InstanceHttpApi, "usage", (handlers) =>
  Effect.gen(function* () {
    return handlers.handle(
      "summary",
      Effect.fn("UsageHttpApi.summary")(function* (ctx) {
        const instance = yield* InstanceState.context
        return yield* UsageStats.aggregate(ctx.query.days, ctx.query.project, instance.worktree)
      }),
    )
  }),
)
