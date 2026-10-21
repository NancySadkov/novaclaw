export * as ModelPrune from "./model-prune"

import { MergePatch } from "../merge-patch"
import type { ConfigProvider } from "../config/provider"


export const stripModel = (
  layers: ReadonlyArray<ConfigProvider.Info>,
  modelID: string,
): ConfigProvider.Info[] | undefined => {
  let found = false
  const next = layers.map((layer) => {
    const pruned = MergePatch.removeAt(layer, ["models", modelID])
    if (pruned === undefined) return layer
    found = true
    return pruned.value as ConfigProvider.Info
  })
  return found ? next : undefined
}

export const refNamesModel = (ref: string | undefined, providerID: string, modelID: string): boolean => {
  if (ref === undefined) return false
  const slash = ref.indexOf("/")
  if (slash <= 0) return false
  return ref.slice(0, slash) === providerID && ref.slice(slash + 1) === modelID
}
