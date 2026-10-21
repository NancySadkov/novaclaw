import type { Effect, Scope } from "effect"
import type { Registration } from "./registration.js"

export interface Declaration<T> {
  readonly id: string
  readonly set?: Partial<T>
  readonly append?: ArrayFields<T>
  readonly remove?: true
}

export type ArrayFields<T> = {
  readonly [K in keyof T as T[K] extends readonly unknown[] | undefined ? K : never]?: T[K]
}

export type Declarative<T> = {
  readonly declare: (items: readonly Declaration<T>[]) => Effect.Effect<Registration, never, Scope.Scope>
}
