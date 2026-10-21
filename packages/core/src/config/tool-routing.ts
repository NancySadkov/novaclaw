export * as ConfigToolRouting from "./tool-routing"

import { Schema } from "effect"

export const Mode = Schema.Literals(["plan", "ask", "surgical", "bypass", "yolo"])
export type Mode = typeof Mode.Type

export class Rule extends Schema.Class<Rule>("ConfigV2.ToolRouting.Rule")({
  mode: Mode.pipe(Schema.optional),
  provider: Schema.String.pipe(Schema.optional),
  model: Schema.String.pipe(Schema.optional),
  tools: Schema.Record(Schema.String, Schema.Boolean),
}) {}

export class Info extends Schema.Class<Info>("ConfigV2.ToolRouting")({
  rules: Schema.Array(Rule),
}) {}

export interface Target {
  readonly mode: Mode
  readonly providerID: string
  readonly modelID: string
}

export const ESSENTIAL_TOOLS: ReadonlySet<string> = new Set(["configure"])

export const offered = (info: Info | undefined, target: Target) => {
  const decisions = new Map<string, boolean>()
  for (const rule of info?.rules ?? []) {
    if (!matches(rule, target)) continue
    for (const [name, enabled] of Object.entries(rule.tools)) decisions.set(name, enabled)
  }
  return (name: string): boolean => (ESSENTIAL_TOOLS.has(name) ? true : (decisions.get(name) ?? true))
}

const matches = (rule: Rule, target: Target): boolean =>
  (rule.mode === undefined || rule.mode === target.mode) &&
  includes(target.providerID, rule.provider) &&
  includes(target.modelID, rule.model)

const includes = (value: string, selector: string | undefined): boolean =>
  selector === undefined || value.toLowerCase().includes(selector.toLowerCase())
