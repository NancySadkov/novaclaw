
import { ConfigAgent } from "@novaclaw/core/config/agent"
import { retargetScratchGrants } from "@novaclaw/core/agent/scratch-grants"
import { unwrap } from "solid-js/store"

export const NOT_COPIED = {
  name: "the target keeps its own name — a copy that renamed it would be a clone, not a tuning",
  title: "the brief stays with the target — title names its job, not its tuning",
  system: "the brief stays with the target — job instructions are the work itself",
  goal: "the brief stays with the target — the objective is the work itself",
  directory: "a checkout is chosen, not inherited — the target keeps its own project",
  avatar: "the face is identity — the target keeps its own",
  superior: "the reporting line is authority, not tuning",
  kind: "posture is identity — an officer tuned like a chat is still an officer",
  shortChat: "posture is identity — see `kind`",
  mode: "roster placement is identity, not tuning",
  hidden: "picker visibility is presentation, not tuning",
  disabled: "a state, not tuning — the target stays live",
  horizonDays: "the scratch retention policy stays with the target",
  color: "the face is identity — the target keeps its own color",
  description: "the brief stays with the target - the summary describes its job",
} as const satisfies Partial<Record<keyof ConfigAgent.Info, string>>

export const copiedFields = (): ReadonlyArray<string> =>
  Object.keys(ConfigAgent.Info.fields).filter((key) => !(key in NOT_COPIED))

export interface SettingsCopy {
  readonly prototypeID: string
  readonly fragment: Record<string, unknown>
  readonly replacesLists: ReadonlyArray<string>
}

const LIST_FIELDS = ["nudges", "adhocTools"] as const

export const planSettingsCopy = (input: {
  readonly prototypeID: string
  readonly targetID: string
  readonly source: Record<string, unknown>
}): SettingsCopy => {
  const fragment: Record<string, unknown> = {}
  for (const key of copiedFields()) {
    const value = input.source[key]
    if (value === undefined || value === null) continue
    if (typeof value === "string" && value.trim() === "") continue
    if (key === "permissions" && Array.isArray(value)) {
      fragment[key] = retargetScratchGrants(input.prototypeID, input.targetID, value as never)
      continue
    }
    fragment[key] = structuredClone(unwrap(value))
  }
  const replacesLists = LIST_FIELDS.filter((field) => fragment[field] !== undefined)
  return { prototypeID: input.prototypeID, fragment, replacesLists }
}
