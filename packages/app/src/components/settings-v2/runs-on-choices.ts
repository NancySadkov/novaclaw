import type { V2TrainRunsOnGetResponse } from "@novaclaw/sdk/v2/client"

export type View = V2TrainRunsOnGetResponse

export type RunsOnChoice =
  | { readonly key: string; readonly kind: "base"; readonly model: string }
  | { readonly key: string; readonly kind: "served"; readonly model: string; readonly name: string; readonly owner?: string; readonly ownerName?: string }
  | { readonly key: string; readonly kind: "adapter"; readonly adapter: string; readonly ownerName?: string; readonly trained?: number }
  | { readonly key: string; readonly kind: "other"; readonly model: string }

export const runsOnChoices = (view: View, agent: string): RunsOnChoice[] => {
  if (!view.ok || view.base === undefined) return []
  const base: RunsOnChoice = { key: `base:${view.base}`, kind: "base", model: view.base }
  const served = (view.served ?? []).map(
    (item): RunsOnChoice => ({
      key: `served:${item.model}`,
      kind: "served",
      model: item.model,
      name: item.name,
      ...(item.owner === undefined ? {} : { owner: item.owner }),
      ...(item.ownerName === undefined ? {} : { ownerName: item.ownerName }),
    }),
  )
  const kept = view.canAssign
    ? (view.kept ?? []).map(
        (item): RunsOnChoice => ({
          key: `adapter:${item.adapter}`,
          kind: "adapter",
          adapter: item.adapter,
          ...(item.ownerName === undefined ? {} : { ownerName: item.ownerName }),
          ...(item.trained === undefined ? {} : { trained: item.trained }),
        }),
      )
    : []
  const known = [base, ...served].some((choice) => "model" in choice && choice.model === view.current)
  const other: RunsOnChoice[] = view.current === undefined || known ? [] : [{ key: `other:${view.current}`, kind: "other", model: view.current }]
  return [base, ...served.toSorted((a, b) => Number(b.kind === "served" && b.owner === agent) - Number(a.kind === "served" && a.owner === agent)), ...kept, ...other]
}

export const currentChoice = (choices: readonly RunsOnChoice[], current: string | undefined): RunsOnChoice | undefined =>
  choices.find((choice) => choice.kind !== "adapter" && choice.model === current)

export const configureHref = (model: string, returnTo: string): string =>
  `/models/configure?${new URLSearchParams({ providerID: model.slice(0, model.indexOf("/")), modelID: model.slice(model.indexOf("/") + 1), returnTo }).toString()}`
