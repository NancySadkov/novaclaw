export * as CommandList from "./list"

import { Effect } from "effect"
import { Command } from "@novaclaw/schema/command"
import { CommandV2 } from "../command"
import { ExternalCommandSource } from "./external-command-source"


export function hints(template: string) {
  const result: string[] = []
  const numbered = template.match(/\$\d+/g)
  if (numbered) {
    for (const match of [...new Set(numbered)].sort()) result.push(match)
  }
  if (template.includes("$ARGUMENTS")) result.push("$ARGUMENTS")
  return result
}

export const list: Effect.Effect<
  Command.Info[],
  never,
  CommandV2.Service | ExternalCommandSource.Service
> = Effect.gen(function* () {
  const commands = yield* CommandV2.Service
  const external = yield* ExternalCommandSource.Service

  const result: Command.Info[] = []
  const seen = new Set<string>()
  for (const cmd of yield* commands.list()) {
    seen.add(cmd.name)
    result.push({ ...cmd, source: "command", hints: hints(cmd.template) })
  }
  for (const [name, entry] of yield* external.entries()) {
    if (seen.has(name)) continue
    result.push({
      name,
      template: "",
      ...(entry.description !== undefined ? { description: entry.description } : {}),
      source: "mcp",
      hints: [...entry.hints],
    })
  }
  return result
})
