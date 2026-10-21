export * as McpExternalCommandSource from "./external-command-source"

import { Effect, Layer } from "effect"
import { ExternalCommandSource } from "@novaclaw/core/command/external-command-source"
import { makeLocationNode } from "@novaclaw/core/effect/app-node"
import { Location } from "@novaclaw/core/location"
import { Log } from "@novaclaw/schema/log"
import { InstanceRef } from "@/effect/instance-ref"
import type { InstanceContext } from "@/project/instance-context"
import { MCP } from "."

export const make = Effect.gen(function* () {
  const mcp = yield* MCP.Service
  const location = yield* Location.Service

  const instance = {
    directory: location.directory,
    worktree: location.directory,
    project: {},
  } as unknown as InstanceContext

  return ExternalCommandSource.Service.of({
    entries: () =>
      Effect.gen(function* () {
        const prompts = yield* mcp.prompts().pipe(
          Effect.provideService(InstanceRef, instance),
          Effect.catchCause((cause) =>
            Log.event("mcp.command.prompts.unavailable", {
              directory: location.directory,
              "mcp.cause": Log.fault(cause),
            }).pipe(Effect.map(() => ({}) as Record<string, never>)),
          ),
        )
        const entries = new Map<string, ExternalCommandSource.Entry>()
        for (const [name, prompt] of Object.entries(prompts)) {
          entries.set(name, {
            description: prompt.description,
            hints: prompt.arguments?.map((_, i) => `$${i + 1}`) ?? [],
            template: mcp
              .getPrompt(
                prompt.client,
                prompt.name,
                prompt.arguments
                  ? Object.fromEntries(prompt.arguments.map((argument, i) => [argument.name, `$${i + 1}`]))
                  : {},
              )
              .pipe(
                Effect.provideService(InstanceRef, instance),
                Effect.map(
                  (template) =>
                    template?.messages
                      .map((message) => (message.content.type === "text" ? message.content.text : ""))
                      .join("\n") || "",
                ),
                Effect.catchCause((cause) =>
                  Log.event("mcp.prompt.resolve.failed", {
                    "mcp.prompt": name,
                    "mcp.cause": Log.fault(cause),
                  }).pipe(Effect.as("")),
                ),
              ),
          })
        }
        return entries
      }),
  })
})

export const layer = Layer.effect(ExternalCommandSource.Service, make)

export const node = makeLocationNode({
  service: ExternalCommandSource.Service,
  layer,
  deps: [MCP.node, Location.node],
})
