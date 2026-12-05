import type { Effect } from "effect"
import type { Corrected, Laid, Page, Store } from "./store"
import { SEARCH_LIMIT, dayAt, monthRange, wordsOf, yesterdayOf, type Caps } from "./words"

export interface Book {
  readonly caps: Caps
  readonly now: () => number
  readonly today: () => string
  readonly yesterday: () => string
  readonly page: (day: string) => Effect.Effect<Page | undefined>
  readonly month: (month: string) => Effect.Effect<readonly Page[]>
  readonly remember: (text: string) => Effect.Effect<Laid>
  readonly correct: (time: string, text: string) => Effect.Effect<Corrected>
  readonly search: (pattern: RegExp, written?: string) => Effect.Effect<readonly Page[]>
}

export const book = (input: {
  readonly store: Store
  readonly agent: string
  readonly caps: Caps
  readonly clock?: () => number
}): Book => {
  const now = input.clock ?? Date.now
  return {
    caps: input.caps,
    now,
    today: () => dayAt(now()),
    yesterday: () => yesterdayOf(now()),
    page: (day) => input.store.page(input.agent, day),
    month: (month) => input.store.list(input.agent, monthRange(month)),
    remember: (text) => input.store.remember(input.agent, text, input.caps, now()),
    correct: (time, text) => input.store.correct(input.agent, time, text, input.caps, now()),
    search: (pattern, written) =>
      input.store.search(input.agent, pattern, SEARCH_LIMIT, now(), written === undefined ? [] : wordsOf(written)),
  }
}
