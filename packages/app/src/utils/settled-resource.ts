import { createMemo, createResource, onCleanup } from "solid-js"


const FAILED = Symbol("novaclaw.settled-resource.failed")
type Failed = typeof FAILED

export type SettledState = "idle" | "loading" | "failed" | "ready"

export interface SettledResource<T> {
  (): T | undefined
  readonly state: SettledState
  readonly idle: boolean
  readonly loading: boolean
  readonly failed: boolean
}

export interface SettledActions<T> {
  readonly refetch: (info?: unknown) => unknown
  readonly mutate: (value: T | undefined) => void
}

export interface SettledFetcherInfo<T> {
  readonly signal: AbortSignal
  readonly value: T | undefined
  readonly refetching: unknown
}

export function createSettledResource<T, S>(
  source: () => S | undefined | null | false,
  fetcher: (source: S, info: SettledFetcherInfo<T>) => T | Promise<T>,
): [SettledResource<T>, SettledActions<T>] {
  const src = createMemo(source)
  const idle = createMemo(() => {
    const value = src()
    return value === undefined || value === null || value === false
  })

  let controller: AbortController | undefined
  onCleanup(() => controller?.abort())
  const [raw, actions] = createResource<T | Failed, S>(src, async (value, info) => {
    controller?.abort()
    controller = new AbortController()
    try {
      const previous = info.value === FAILED ? undefined : (info.value as T | undefined)
      return await fetcher(value, { value: previous, refetching: info.refetching, signal: controller.signal })
    } catch {
      return FAILED
    }
  })

  const settled = createMemo<T | Failed | undefined>(() => {
    const state = raw.state
    if (state === "errored") return FAILED
    if (state === "ready" || state === "refreshing") return raw.latest
    return undefined
  })

  const failed = createMemo(() => settled() === FAILED)
  const value = createMemo<T | undefined>(() => {
    const held = settled()
    return held === FAILED ? undefined : held
  })

  const read = () => value()
  Object.defineProperties(read, {
    idle: { get: () => idle() },
    loading: { get: () => raw.loading },
    failed: { get: () => failed() },
    state: {
      get: (): SettledState => (failed() ? "failed" : raw.loading ? "loading" : idle() ? "idle" : "ready"),
    },
  })

  return [
    read as unknown as SettledResource<T>,
    {
      refetch: (info?: unknown) => actions.refetch(info),
      mutate: (next: T | undefined) => {
        ;(actions.mutate as unknown as (updater: () => T | undefined) => void)(() => next)
      },
    },
  ]
}

export function answeredNothing(resource: SettledResource<unknown>): boolean {
  return resource.state === "ready" && !resource()
}
