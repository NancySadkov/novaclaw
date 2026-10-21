import { EOL } from "os"
import { basename } from "path"
import { Effect } from "effect"
import { Agent } from "../../../agent/agent"
import { fail } from "../../effect-cmd"
import { InstanceRef } from "@/effect/instance-ref"

export const debugAgent = Effect.fn("Cli.debug.agent")(function* (args: { name: string }) {
  const ctx = yield* InstanceRef
  if (!ctx) return
  const agent = yield* Agent.Service.use((svc) => svc.get(args.name))
  if (!agent) {
    process.stderr.write(
      `Agent ${args.name} not found, run '${basename(process.execPath)} agent list' to get an agent list` + EOL,
    )
    return yield* fail("", 1)
  }
  process.stdout.write(JSON.stringify(agent, null, 2) + EOL)
})
