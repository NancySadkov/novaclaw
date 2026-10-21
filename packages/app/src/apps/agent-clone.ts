
import { ConfigAgent } from "@novaclaw/core/config/agent"
import { AgentV2 } from "@novaclaw/core/agent"
import { retargetScratchGrants } from "@novaclaw/core/agent/scratch-grants"
import { OfficerName } from "@novaclaw/core/agent/officer-name"
import { modelRef } from "./agent-model"
import type { AgentLike } from "./contacts"

export class ProtectedAgentCloneRefusal extends Error {
  readonly name = "ProtectedAgentCloneRefusal"
}

export const isProtectedAgentCloneRefusal = (error: unknown): error is ProtectedAgentCloneRefusal =>
  error instanceof ProtectedAgentCloneRefusal

export const NOT_CLONED = {
  name: "the clone is given its own drawn name",
  disabled: "a clone is created live, never pre-disabled",
  directory: "a checkout is chosen, not inherited — the clone starts in its own scratch",
} as const satisfies Partial<Record<keyof ConfigAgent.Info, string>>

export const clonedFields = (): ReadonlyArray<string> =>
  Object.keys(ConfigAgent.Info.fields).filter((key) => !(key in NOT_CLONED))

export interface Clone {
  readonly id: string
  readonly name: string
  readonly fragment: Record<string, unknown>
}

export const cloneAgent = async (input: {
  readonly source: AgentLike
  readonly roster: readonly AgentLike[]
  readonly random: () => number
  readonly updateConfig: (patch: { readonly agents: Record<string, Record<string, unknown>> }) => Promise<unknown>
}): Promise<Clone> => {
  const plan = planClone({
    source: input.source,
    taken: input.roster.flatMap((row) => [row.id, row.name ?? ""]),
    random: input.random,
  })
  await input.updateConfig({ agents: { [plan.id]: plan.fragment } })
  return plan
}

export const planClone = (input: {
  readonly source: AgentLike
  readonly taken: Iterable<string>
  readonly random: () => number
}): Clone => {
  if (AgentV2.isProtected(input.source.id))
    throw new ProtectedAgentCloneRefusal(
      input.source.id === "owner"
        ? "The instance owner is your own identity and cannot be cloned."
        : "Nova is the single CEO of this instance. To have another Nova, deploy a separate NovaClaw instance.",
    )
  const name = OfficerName.pick({ taken: input.taken, random: input.random })
  const fragment: Record<string, unknown> = { name: OfficerName.display(name) }
  const source = (input.source.config ?? (input.source as unknown as Record<string, unknown>)) as Record<
    string,
    unknown
  >
  for (const key of clonedFields()) {
    const value = source[key]
    if (value === undefined || value === null) continue
    if (typeof value === "string" && value.trim() === "") continue
    if (key === "model") {
      const model = value as { readonly providerID?: string; readonly id?: string; readonly variant?: string }
      if (model.providerID && model.id) fragment["model"] = modelRef({ providerID: model.providerID, id: model.id })
      if (model.variant) fragment["variant"] = model.variant
      continue
    }
    if (key === "avatar") {
      const derived = typeof value === "string" && value.startsWith(`/api/agent/${input.source.id}/avatar`)
      if (!derived) fragment["avatar"] = value
      continue
    }
    if (key === "permissions" && Array.isArray(value)) {
      fragment["permissions"] = retargetScratchGrants(input.source.id, name, value as never)
      continue
    }
    fragment[key] = value
  }
  if (fragment["mode"] === undefined) fragment["mode"] = "primary"
  return { id: name, name: OfficerName.display(name), fragment }
}
