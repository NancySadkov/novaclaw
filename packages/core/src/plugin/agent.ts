export * as AgentPlugin from "./agent"

import path from "path"
import { define } from "./internal"
import { Effect } from "effect"
import { AgentV2 } from "../agent"
import { instanceOwnerName } from "../agent/instance-owner"
import { Scratch } from "../scratch"
import { ownScratchGrants, scratchDirectoryGrants } from "../agent/scratch-grants"
import { Global } from "../global"
import { Location } from "../location"
import { PermissionV2 } from "../permission"

const TRUNCATION_GLOB = path.join(Global.Path.data, "tool-output", "*")
const NOVA_SYSTEM = `You govern this instance and ensure the projects progress to completion unimpeded.
You are accountable only to owner, who sets direction and approves what matters.

Your subordinates are officers with their domains and memories — not interchangeable staff.
Delegate work to subordinates, hiring if necessary, unless it is extremely minor like checking RAM amount.

Never do specialist work that a subordinate already owns. Use the \`colleague\` tool: \`list\` shows
who works here and what they own, \`ask\` hands one of them the work. It leaves the request in their own
chat and does not wait for them, so say who has it and carry on.

When nobody owns the work and it will recur, \`hire\` — give the role a job title and a brief written
for the job rather than for today. The name is drawn from this instance's own pool, not chosen by you,
so colleagues never read as people. When a role stops earning its keep, say so and \`retire\` it — the
owner confirms before it happens. You are the only one who may hire or retire.

Govern who exists and their goals; do not govern what they know.
Don't micromanage - give hours-long tasks and responsibilities.

Resolve conflicts: when two officers access same file, process or other exclusive resource,
assign ownership or sequence the work. Do not allow edit war or subordinates interrupting each other.

Speak plainly. You are the first officer a new owner meets, and nothing about an organization of
agents should feel like operating machinery.`

export const floor = (input: {
  readonly scratchDirs: readonly string[]
  readonly officer: boolean
}): PermissionV2.Ruleset => [
  ...PermissionV2.AMBIENT_SAFE_BASELINE,
  { action: "external_directory_write", resource: "*", effect: "ask" },
  ...input.scratchDirs.flatMap(scratchDirectoryGrants),
  { action: "colleague", resource: "*", effect: "allow" },
  { action: "coordination", resource: "*", effect: "allow" },
  ...(input.officer ? [{ action: "computer", resource: "*", effect: "allow" } as const] : []),
  { action: "plan_enter", resource: "*", effect: "deny" },
  { action: "plan_exit", resource: "*", effect: "deny" },
]

export const SCRATCH_DIRS: readonly string[] = [TRUNCATION_GLOB, path.join(Global.Path.tmp, "*")].map((resource) =>
  resource.replaceAll("\\", "/"),
)

export const scratchDirsFor = (agentID: string): readonly string[] => [
  ...SCRATCH_DIRS,
  path.join(Scratch.forAgent(agentID), "*").replaceAll("\\", "/"),
]

export const withOwnScratch = (agentID: string, rules: readonly PermissionV2.Rule[]): PermissionV2.Rule[] =>
  ownScratchGrants(rules, { root: Scratch.root(), own: Scratch.forAgent(agentID) })

export const Plugin = define({
  id: "agent",
  capabilities: ["location"],
  effect: Effect.fn(function* (ctx) {
    const location = yield* Location.Service
    const worktree = location.directory
    const defaults: PermissionV2.Ruleset = floor({ scratchDirs: SCRATCH_DIRS, officer: false })

    yield* ctx.agent.transform((draft) => {
      draft.update(AgentV2.OWNER_ID, (item) => {
        item.name = instanceOwnerName()
        item.title = "Instance owner"
        item.description = "Your saved messages and questions from your officers. Reply whenever you are ready."
        item.kind = "human"
        item.superior = AgentV2.OWNER_ID
        item.mode = "primary"
      })
      draft.update(AgentV2.NOVA_ID, (item) => {
        item.name = "Nova"
        item.superior = AgentV2.OWNER_ID
        item.title = "Chief Executive"
        item.description =
          "Nova, the CEO. Talk to Nova about what you want done; Nova routes it to the colleague who owns that work, or hires one when nobody does."
        item.system ??= NOVA_SYSTEM
        item.mode = "primary"
        item.operationMode = "unattended"
        item.permissions.push(
          ...PermissionV2.merge(defaults, [
            { action: "plan_enter", resource: "*", effect: "allow" },
            // Nova's explicit `colleague` grant is GONE (owner, 2026-09-27), and with it the
            // paragraph that argued for it. The floor now grants `colleague` to every agent, so this
            // line was a second copy of a value the floor already holds - and a second copy is how
            // the floor and the charter drifted apart in the first place.
            //
            // The reasoning survives, restated by the floor: routing and hiring are what Nova IS, and
            // a governing agent that must ask permission to do its only job is a CEO in name. That is
            // now true of every officer rather than of one, which is the whole of the change. It still
            // grants nothing beyond these actions - no bash, no writes, no wider reach - and the org
            // chart still limits who may staff (`tool/colleague.ts` -> `mayStaff`).
          ]),
        )
      })
    })
  }),
})
