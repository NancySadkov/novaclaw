export * as ContextTemplate from "./context-template"


export interface Slot {
  readonly name: string
  readonly purpose: string
}

export const SLOTS = [
  {
    name: "projectGrounding",
    purpose: "The grounding cadence's steer: what the folder looks like now, for an agent working on it.",
  },
  {
    name: "toolCatalogueUpdate",
    purpose: "A note that the tool catalogue moved since the frozen prefix was taken.",
  },
  {
    name: "maxSteps",
    purpose: "The step-budget notice for a turn that has run long.",
  },
] as const satisfies readonly Slot[]

export type SlotName = (typeof SLOTS)[number]["name"]

export const tailSlotNames = (): readonly SlotName[] => SLOTS.map((slot) => slot.name)

export const tailMessages = <M>(items: { readonly [K in SlotName]?: M | undefined }): readonly M[] =>
  tailSlotNames().flatMap((name) => {
    const item = items[name]
    return item === undefined ? [] : [item]
  })

export const describe = (): string =>
  SLOTS.map((slot) => `${slot.name.padEnd(20)} tail       ${slot.purpose}`).join("\n")
