import { createMemo, type Accessor } from "solid-js"
import type { SettledResource } from "@/utils/settled-resource"

export type ListState<T> =
  | { readonly kind: "idle" }
  | { readonly kind: "loading" }
  | { readonly kind: "failed" }
  | { readonly kind: "empty" }
  | { readonly kind: "loaded"; readonly items: readonly T[] }

export interface ListStateInput<T> {
  readonly idle?: boolean
  readonly loading?: boolean
  readonly failed?: boolean
  readonly items?: readonly T[] | undefined
}

export function listStateOf<T>(input: ListStateInput<T>): ListState<T> {
  if (input.failed) return { kind: "failed" }
  if (input.loading) return { kind: "loading" }
  if (input.idle) return { kind: "idle" }
  const items = input.items
  if (items === undefined) return { kind: "failed" }
  if (items.length === 0) return { kind: "empty" }
  return { kind: "loaded", items }
}

export interface ListStateOptions<T> {
  readonly items?: () => readonly T[] | undefined
  readonly failedWhen?: () => boolean
}

export function createListState<T>(
  resource: SettledResource<readonly T[]>,
  options?: ListStateOptions<T>,
): Accessor<ListState<T>> {
  return createMemo(() =>
    listStateOf<T>({
      failed: resource.failed || (options?.failedWhen?.() ?? false),
      loading: resource.loading,
      idle: resource.idle,
      items: options?.items ? options.items() : resource(),
    }),
  )
}
