import { Effect } from "effect"
import type { Corrected, Page, Store } from "./store"
import { RECENT_TOKENS, latestOf, type Shown } from "./recall"
import { SEARCH_LIMIT, focusedOn, monthRange, wordsOf, yesterdayOf, type Caps } from "./words"

export interface Book {
  readonly caps: Caps
  readonly now: () => number
  readonly yesterday: () => string
  readonly page: (day: string) => Effect.Effect<Page | undefined>
  readonly month: (month: string) => Effect.Effect<readonly Page[]>
  readonly recent: () => Effect.Effect<readonly Shown[]>
  readonly correct: (day: string, time: string, text: string) => Effect.Effect<Corrected>
  readonly search: (pattern: RegExp, written?: string) => Effect.Effect<readonly Page[]>
}

export const book = (input: {
  readonly store: Store
  readonly agent: string
  readonly caps: Caps
  readonly recentTokens?: number
  readonly clock?: () => number
}): Book => {
  const now = input.clock ?? Date.now
  return {
    caps: input.caps,
    now,
    yesterday: () => yesterdayOf(now()),
    page: (day) => input.store.page(input.agent, day),
    month: (month) => input.store.list(input.agent, monthRange(month)),
    recent: () => input.store.list(input.agent).pipe(Effect.map((pages) => latestOf(pages, input.recentTokens ?? RECENT_TOKENS))),
    correct: (day, time, text) => input.store.correct(input.agent, day, time, text, now()),
    search: (pattern, written) => {
      const words = written === undefined ? [] : wordsOf(written)
      return input.store
        .search(input.agent, pattern, SEARCH_LIMIT, now(), words)
        .pipe(Effect.map((pages) => pages.map((page) => focusedOn(page, pattern, words, input.caps.chars))))
    },
  }
}
