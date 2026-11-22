
import { AgentV2 } from "@novaclaw/core/agent"
import { OfficerName } from "@novaclaw/core/agent/officer-name"
import type { AgentLike } from "./contacts"

export interface Hire {
  readonly id: string
  readonly name: string
  readonly fragment: Record<string, unknown>
}

export const planHire = (input: { readonly roster: readonly AgentLike[]; readonly random: () => number }): Hire => {
  const drawn = OfficerName.pick({
    taken: input.roster.flatMap((agent) => [agent.id, agent.name ?? ""]),
    random: input.random,
  })
  const name = OfficerName.display(drawn)
  return { id: AgentV2.mintID(), name, fragment: { name, mode: "primary" } }
}
