export * as JhDataflow from "./dataflow"


import type { JhStep } from "./step"
import type { JhTree } from "./tree"

export interface Issue {
  readonly severity: "error"
  readonly code: "dangling_consumes" | "duplicate_produce"
  readonly step: number
  readonly artifact: string
}

export function validate(
  children: ReadonlyArray<JhStep.StepDraft>,
  available: ReadonlySet<string>,
): ReadonlyArray<Issue> {
  const issues: Issue[] = []
  const producedByEarlier = new Map<string, number>()

  for (let i = 0; i < children.length; i++) {
    for (const c of children[i]!.consumes ?? []) {
      if (!available.has(c.id) && !producedByEarlier.has(c.id)) {
        issues.push({ severity: "error", code: "dangling_consumes", step: i, artifact: c.id })
      }
    }
    for (const p of children[i]!.produces ?? []) {
      if (available.has(p.id) || producedByEarlier.has(p.id)) {
        issues.push({ severity: "error", code: "duplicate_produce", step: i, artifact: p.id })
      }
      if (!producedByEarlier.has(p.id)) producedByEarlier.set(p.id, i)
    }
  }

  return issues
}

export function producerIndex(tree: JhTree.Tree): ReadonlyMap<string, JhStep.StepID> {
  const map = new Map<string, JhStep.StepID>()
  for (const node of tree.nodes.values()) {
    for (const p of node.draft.produces ?? []) map.set(p.id, node.id)
  }
  return map
}

export function closure(tree: JhTree.Tree, id: JhStep.StepID): ReadonlySet<string> {
  const node = tree.nodes.get(id)
  if (!node) return new Set()
  const producers = producerIndex(tree)
  const result = new Set<string>()
  const worklist = (node.draft.consumes ?? []).map((r) => r.id)
  while (worklist.length > 0) {
    const aid = worklist.pop()!
    if (result.has(aid)) continue
    result.add(aid)
    const producerID = producers.get(aid)
    if (!producerID) continue
    const producerNode = tree.nodes.get(producerID)
    if (!producerNode) continue
    for (const c of producerNode.draft.consumes ?? []) worklist.push(c.id)
  }
  for (const p of node.draft.produces ?? []) result.delete(p.id)
  return result
}

export function cardinality(tree: JhTree.Tree, id: JhStep.StepID): number {
  return closure(tree, id).size
}

export function density(children: ReadonlyArray<JhStep.StepDraft>): number {
  let count = 0
  for (let j = 0; j < children.length; j++) {
    for (const c of children[j]!.consumes ?? []) {
      for (let i = 0; i < j; i++) {
        if ((children[i]!.produces ?? []).some((p) => p.id === c.id)) count++
      }
    }
  }
  return count
}
