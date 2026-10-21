export * as SessionFeature from "./session-feature"

import { Schema } from "effect"

export const Name = Schema.Literals([
  "quality",
  "affective",
  "thinkingBudget",
  "surgicalEdits",
  "askBeforeChanges",
  "safeMode",
  "contextBudget",
  "shortChat",
])
export type Name = typeof Name.Type
