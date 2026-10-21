import { Effect, Layer } from "effect"
import { SettingsConfigStore } from "@novaclaw/core/settings-config-store"

export type SettingsState = { current: Record<string, unknown> }

export const settingsStub = (state: SettingsState = { current: {} }) =>
  Layer.succeed(
    SettingsConfigStore.Service,
    SettingsConfigStore.Service.of({
      all: () => Effect.sync(() => state.current),
      get: (key) => Effect.sync(() => state.current[key]),
      serverPassword: () =>
        Effect.sync(() => {
          const password = (state.current.server as { password?: unknown } | undefined)?.password
          return typeof password === "string" && password.length > 0 ? password : undefined
        }),
      set: (key, value) => Effect.sync(() => void (state.current = { ...state.current, [key]: value })),
      update: (key, change) =>
        Effect.sync(() => void (state.current = { ...state.current, [key]: change(state.current[key]) })),
      remove: (key) =>
        Effect.sync(() => {
          const next = { ...state.current }
          delete next[key]
          state.current = next
        }),
      unreadable: () => Effect.succeed([]),
      isEmpty: () => Effect.sync(() => Object.keys(state.current).length === 0),
    }),
  )
