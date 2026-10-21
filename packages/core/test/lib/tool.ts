import { AgentV2 } from "@novaclaw/core/agent"
import { SessionMessage } from "@novaclaw/core/session/message"
import { ToolPolicyGate } from "@novaclaw/core/tool-policy-gate"
import { ToolRegistry } from "@novaclaw/core/tool/registry"
import { Effect, Layer } from "effect"

export const bypassedPolicyGate = Layer.succeed(
  ToolPolicyGate.Service,
  ToolPolicyGate.Service.of({
    install: () => Effect.void,
    installed: () => Effect.succeed([]),
    list: () => Effect.succeed([]),
    screen: (input) => Effect.succeed({ kind: "run", input: input.input }),
  }),
)

export const toolIdentity = {
  agent: AgentV2.ID.make("build"),
  assistantMessageID: SessionMessage.ID.make("msg_tool_test"),
}

export const toolDefinitions = (
  registry: ToolRegistry.Interface,
  permissions?: Parameters<typeof registry.materialize>[0],
) => registry.materialize(permissions).pipe(Effect.map((materialized) => materialized.definitions))

export const settleTool = (registry: ToolRegistry.Interface, input: ToolRegistry.ExecuteInput) =>
  registry.materialize().pipe(Effect.flatMap((materialized) => materialized.settle(input)))

export const executeTool = (registry: ToolRegistry.Interface, input: ToolRegistry.ExecuteInput) =>
  registry
    .materialize([], () => true, new Set([input.call.name]))
    .pipe(
      Effect.flatMap((materialized) => materialized.settle(input)),
      Effect.map((settlement) => settlement.result),
    )
