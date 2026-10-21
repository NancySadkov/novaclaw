export * as JhTree from "./tree"


import type { JhStep } from "./step"

export type Status = "pending" | "expanded" | "committed" | "blocked"

export interface Node {
  readonly id: JhStep.StepID
  readonly parent: JhStep.StepID | undefined
  readonly draft: Omit<JhStep.StepDraft, "substeps">
  readonly children: ReadonlyArray<JhStep.StepID>
  readonly status: Status
  readonly depth: number
}

export interface Tree {
  readonly root: JhStep.StepID
  readonly nodes: ReadonlyMap<string, Node>
}

export class AttachError {
  constructor(
    readonly reason: "unknown_parent" | "already_expanded" | "max_depth" | "empty",
    readonly detail: string,
  ) {}
}

const asID = (s: string): JhStep.StepID => s as JhStep.StepID

export const ROOT_ID = asID("root")

export function create(rootDraft: Omit<JhStep.StepDraft, "substeps">): Tree {
  const root: Node = { id: ROOT_ID, parent: undefined, draft: rootDraft, children: [], status: "pending", depth: 0 }
  return { root: ROOT_ID, nodes: new Map([[ROOT_ID, root]]) }
}

function buildSubtree(
  out: Map<string, Node>,
  draft: JhStep.StepDraft,
  id: JhStep.StepID,
  parent: JhStep.StepID,
  depth: number,
  maxDepth: number,
): AttachError | undefined {
  if (depth > maxDepth) return new AttachError("max_depth", `node ${id} at depth ${depth} exceeds maxDepth ${maxDepth}`)
  const { substeps, ...rest } = draft
  const kids = substeps ?? []
  const childIDs: JhStep.StepID[] = []
  for (let i = 0; i < kids.length; i++) {
    const childID = asID(`${id}.${i + 1}`)
    const err = buildSubtree(out, kids[i]!, childID, id, depth + 1, maxDepth)
    if (err) return err
    childIDs.push(childID)
  }
  out.set(id, { id, parent, draft: rest, children: childIDs, status: kids.length > 0 ? "expanded" : "pending", depth })
  return undefined
}

export function attach(
  tree: Tree,
  parentID: JhStep.StepID,
  drafts: ReadonlyArray<JhStep.StepDraft>,
  maxDepth: number,
): Tree | AttachError {
  const parent = tree.nodes.get(parentID)
  if (!parent) return new AttachError("unknown_parent", parentID)
  if (parent.status !== "pending") return new AttachError("already_expanded", `${parentID} is ${parent.status}`)
  if (drafts.length === 0) return new AttachError("empty", `${parentID} got no drafts`)

  const temp = new Map<string, Node>()
  const childIDs: JhStep.StepID[] = []
  for (let i = 0; i < drafts.length; i++) {
    const childID = asID(`${parentID}.${i + 1}`)
    const err = buildSubtree(temp, drafts[i]!, childID, parentID, parent.depth + 1, maxDepth)
    if (err) return err
    childIDs.push(childID)
  }

  const nodes = new Map(tree.nodes)
  nodes.set(parentID, { ...parent, status: "expanded", children: childIDs })
  for (const [k, v] of temp) nodes.set(k, v)
  return { root: tree.root, nodes }
}

export function appendChild(
  tree: Tree,
  parentID: JhStep.StepID,
  draft: JhStep.StepDraft,
  maxDepth: number,
): Tree | AttachError {
  const parent = tree.nodes.get(parentID)
  if (!parent) return new AttachError("unknown_parent", parentID)
  const childID = asID(`${parentID}.${parent.children.length + 1}`)
  const temp = new Map<string, Node>()
  const err = buildSubtree(temp, draft, childID, parentID, parent.depth + 1, maxDepth)
  if (err) return err
  const nodes = new Map(tree.nodes)
  nodes.set(parentID, { ...parent, status: "expanded", children: [...parent.children, childID] })
  for (const [k, v] of temp) nodes.set(k, v)
  return { root: tree.root, nodes }
}

export function get(tree: Tree, id: JhStep.StepID): Node | undefined {
  return tree.nodes.get(id)
}

export function fill(tree: Tree, id: JhStep.StepID, draft: Omit<JhStep.StepDraft, "substeps">): Tree {
  const node = tree.nodes.get(id)
  if (!node) return tree
  const nodes = new Map(tree.nodes)
  nodes.set(id, { ...node, draft })
  return { root: tree.root, nodes }
}

export function setStatus(tree: Tree, id: JhStep.StepID, status: Status): Tree {
  const node = tree.nodes.get(id)
  if (!node) return tree
  const nodes = new Map(tree.nodes)
  nodes.set(id, { ...node, status })
  return { root: tree.root, nodes }
}

export function nextPending(tree: Tree): Node | undefined {
  const walk = (id: JhStep.StepID): Node | undefined => {
    const node = tree.nodes.get(id)
    if (!node) return undefined
    if (node.status === "pending") return node
    if (node.status === "expanded") {
      for (const childID of node.children) {
        const found = walk(childID)
        if (found) return found
      }
    }
    return undefined
  }
  return walk(tree.root)
}

export function children(tree: Tree, id: JhStep.StepID): ReadonlyArray<Node> {
  const node = tree.nodes.get(id)
  if (!node) return []
  return node.children.map((cid) => tree.nodes.get(cid)).filter((n): n is Node => n !== undefined)
}

export function allChildrenCommitted(tree: Tree, id: JhStep.StepID): boolean {
  const node = tree.nodes.get(id)
  if (!node || node.children.length === 0) return false
  return node.children.every((cid) => tree.nodes.get(cid)?.status === "committed")
}

export function size(tree: Tree): number {
  return tree.nodes.size
}

export function ancestors(tree: Tree, id: JhStep.StepID): ReadonlyArray<Node> {
  const out: Node[] = []
  let cur = tree.nodes.get(id)
  while (cur && cur.parent !== undefined) {
    const p = tree.nodes.get(cur.parent)
    if (!p) break
    out.push(p)
    cur = p
  }
  return out.reverse()
}
