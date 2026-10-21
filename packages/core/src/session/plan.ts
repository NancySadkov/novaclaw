export * as SessionPlan from "./plan"

import { Effect } from "effect"
import type { JhEngine } from "../jh/engine"
import type { JhTree } from "../jh/tree"
import type { SessionSchema } from "./schema"
import { SessionComponentRegistry } from "./component-registry"

const planStatus = (status: JhTree.Status): string =>
  status === "committed"
    ? "completed"
    : status === "blocked"
      ? "blocked"
      : status === "expanded"
        ? "in_progress"
        : "pending"

export const projectJh = (
  components: SessionComponentRegistry.Interface,
  input: {
    readonly sessionID: SessionSchema.ID
    readonly goal: string
    readonly state: JhEngine.State
    readonly now: number
  },
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const leaves = [...input.state.tree.nodes.values()].filter((node) => node.children.length === 0)
    const verified = new Map<string, string>()
    for (const entry of input.state.log)
      if (entry.type === "verification") {
        if (entry.ok) verified.set(entry.step, entry.detail)
        else verified.delete(entry.step)
      }
    yield* components.put({ sessionID: input.sessionID, kind: "goal", value: { text: input.goal }, system: true })
    yield* components.replaceSet({
      sessionID: input.sessionID,
      kind: "plan",
      system: true,
      items: leaves.map((node, position) => ({
        id: SessionComponentRegistry.planComponentID(position),
        value: {
          position,
          text: node.draft.goal,
          status: node.status === "committed" && !verified.has(node.id) ? "blocked" : planStatus(node.status),
          verdict:
            node.status === "committed" && verified.has(node.id)
              ? {
                  check: JSON.stringify(node.draft.check ?? { type: "artifact_present" }),
                  passedAt: input.now,
                  evidence: verified.get(node.id) || "the check passed with no output to quote",
                }
              : null,
        },
      })),
    })
  }).pipe(Effect.orDie)
