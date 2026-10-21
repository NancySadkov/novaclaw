import type { ModelV2Info } from "@novaclaw/sdk/v2"


export function modelCost(model: Pick<ModelV2Info, "cost">) {
  return model.cost.find((c) => !c.tier) ?? model.cost[0]
}

export function modelVariantIDs(model: Pick<ModelV2Info, "variants">) {
  return model.variants.map((v) => v.id)
}

export function modelReasoning(model: Pick<ModelV2Info, "variants">) {
  return model.variants.length > 0
}

export function modelHasInput(model: Pick<ModelV2Info, "capabilities">, kind: string) {
  return model.capabilities.input.some((m) => m.startsWith(kind))
}
