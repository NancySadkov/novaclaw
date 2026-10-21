export * as Sqlite from "./sqlite"

import { Context } from "effect"

export class Native extends Context.Service<Native, unknown>()("@novaclaw/core/database/SqliteNative") {}

let migrationsInFlight = 0

export const enterMigration = (): void => {
  migrationsInFlight += 1
}

export const exitMigration = (): void => {
  migrationsInFlight = Math.max(0, migrationsInFlight - 1)
}

export const migrationInProgress = (): boolean => migrationsInFlight > 0
