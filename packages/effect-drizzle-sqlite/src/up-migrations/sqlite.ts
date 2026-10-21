import type { TablesRelationalConfig } from "drizzle-orm/_relations"
import type { MigrationMeta } from "drizzle-orm/migrator"
import type { AnyRelations } from "drizzle-orm/relations"
import { type SQL, sql } from "drizzle-orm/sql/sql"
import type { BaseSQLiteDatabase } from "drizzle-orm/sqlite-core"
import type { SQLiteSession } from "drizzle-orm/sqlite-core/session"
import { GET_VERSION_FOR, MIGRATIONS_TABLE_VERSIONS, type UpgradeResult } from "./utils"

export type SQLiteMigrationTableRow = { id: number | null; hash: string; created_at: number }

type AsyncSQLiteDatabaseWithSession = BaseSQLiteDatabase<"async", unknown, Record<string, unknown>> & {
  session: {
    all<T>(query: SQL): Promise<T[]>
  }
  transaction<T>(transaction: (tx: { run(query: SQL): Promise<unknown> }) => Promise<T>): Promise<T>
}

type SQLiteMigrationBackfillEntry = {
  name: string
  selector:
    | { column: "id"; value: number }
    | { column: "created_at"; value: number }
    | { column: "hash"; value: string }
}

function unmatchedMigrationError(unmatched: SQLiteMigrationTableRow[]) {
  return new Error(
    `While upgrading your database migrations table we found ${unmatched.length} (${unmatched
      .map((it) => `[id: ${it.id}, created_at: ${it.created_at}]`)
      .join(
        ", ",
      )}) migrations in the database that do not match any local migration. This means that some migrations were applied to the database but are missing from the local environment`,
  )
}

export function prepareSQLiteMigrationBackfill(
  dbRows: SQLiteMigrationTableRow[],
  localMigrations: MigrationMeta[],
): SQLiteMigrationBackfillEntry[] {
  const sortedLocalMigrations = [...localMigrations].sort((a, b) =>
    a.folderMillis !== b.folderMillis ? a.folderMillis - b.folderMillis : (a.name ?? "").localeCompare(b.name ?? ""),
  )
  const byMillis = new Map<number, MigrationMeta[]>()
  const byHash = new Map<string, MigrationMeta>()
  for (const migration of sortedLocalMigrations) {
    if (!byMillis.has(migration.folderMillis)) {
      byMillis.set(migration.folderMillis, [])
    }
    byMillis.get(migration.folderMillis)!.push(migration)
    byHash.set(migration.hash, migration)
  }

  const toApply: SQLiteMigrationBackfillEntry[] = []
  const unmatched: SQLiteMigrationTableRow[] = []

  for (const dbRow of dbRows) {
    const stringified = String(dbRow.created_at)
    const millis = Number(stringified.substring(0, stringified.length - 3) + "000")
    const candidates = byMillis.get(millis)

    const matchedByMillis = candidates?.length === 1 ? candidates[0] : undefined
    const matchedByCandidateHash =
      candidates && candidates.length > 1
        ? candidates.find((candidate) => candidate.hash && dbRow.hash && candidate.hash === dbRow.hash)
        : undefined
    const matchedByHash = matchedByMillis || matchedByCandidateHash ? undefined : byHash.get(dbRow.hash)
    const matched = matchedByMillis ?? matchedByCandidateHash ?? matchedByHash

    if (matched) {
      toApply.push({
        name: matched.name,
        selector:
          dbRow.id !== null
            ? { column: "id", value: dbRow.id }
            : matchedByMillis
              ? { column: "created_at", value: dbRow.created_at }
              : { column: "hash", value: dbRow.hash },
      })
      continue
    }

    unmatched.push(dbRow)
  }

  if (unmatched.length > 0) {
    throw unmatchedMigrationError(unmatched)
  }

  return toApply
}

export function buildSQLiteMigrationBackfillStatements(
  migrationsTable: string,
  backfillEntries: SQLiteMigrationBackfillEntry[],
) {
  const table = sql`${sql.identifier(migrationsTable)}`
  const statements: SQL[] = [
    sql`ALTER TABLE ${table} ADD COLUMN ${sql.identifier("name")} text`,
    sql`ALTER TABLE ${table} ADD COLUMN ${sql.identifier("applied_at")} TEXT`,
  ]

  for (const backfillEntry of backfillEntries) {
    const updateQuery = sql`UPDATE ${table} SET ${sql.identifier("name")} = ${backfillEntry.name}, ${sql.identifier(
      "applied_at",
    )} = NULL WHERE`

    updateQuery.append(sql` ${sql.identifier(backfillEntry.selector.column)} = ${backfillEntry.selector.value}`)

    statements.push(updateQuery)
  }

  return statements
}

export function upgradeSyncIfNeeded(
  migrationsTable: string,
  session: SQLiteSession<"sync", unknown, Record<string, unknown>, AnyRelations, TablesRelationalConfig>,
  localMigrations: MigrationMeta[],
): UpgradeResult {
  const tableExists = session.all(sql`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ${migrationsTable}`)

  if (tableExists.length === 0) {
    return { newDb: true }
  }

  const rows = session.all<{ column_name: string }>(
    sql`SELECT name as column_name FROM pragma_table_info(${migrationsTable})`,
  )

  const version = GET_VERSION_FOR.sqlite(rows.map((r) => r.column_name))

  for (let v = version; v < MIGRATIONS_TABLE_VERSIONS.sqlite; v++) {
    const upgradeFn = upgradeSyncFunctions[v]
    if (!upgradeFn) {
      throw new Error(`No upgrade path from migration table version ${v} to ${v + 1}`)
    }
    upgradeFn(migrationsTable, session, localMigrations)
  }

  return { newDb: false }
}

const upgradeSyncFunctions: Record<
  number,
  (
    migrationsTable: string,
    session: SQLiteSession<"sync", unknown, Record<string, unknown>, AnyRelations, TablesRelationalConfig>,
    localMigrations: MigrationMeta[],
  ) => void
> = {
  0: (migrationsTable, session, localMigrations) => {
    const table = sql`${sql.identifier(migrationsTable)}`
    const dbRows = session.all<SQLiteMigrationTableRow>(sql`SELECT id, hash, created_at FROM ${table} ORDER BY id ASC`)
    const statements = buildSQLiteMigrationBackfillStatements(
      migrationsTable,
      prepareSQLiteMigrationBackfill(dbRows, localMigrations),
    )

    session.transaction((tx) => {
      for (const statement of statements) {
        tx.run(statement)
      }
    })
  },
}

export async function upgradeAsyncIfNeeded(
  migrationsTable: string,
  db: AsyncSQLiteDatabaseWithSession,
  localMigrations: MigrationMeta[],
): Promise<UpgradeResult> {
  const tableExists = await db.session.all(
    sql`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ${migrationsTable}`,
  )

  if (tableExists.length === 0) {
    return { newDb: true }
  }

  const rows = await db.session.all<{ column_name: string }>(
    sql`SELECT name as column_name FROM pragma_table_info(${migrationsTable})`,
  )

  const version = GET_VERSION_FOR.sqlite(rows.map((r) => r.column_name))

  for (let v = version; v < MIGRATIONS_TABLE_VERSIONS.sqlite; v++) {
    const upgradeFn = upgradeAsyncFunctions[v]
    if (!upgradeFn) {
      throw new Error(`No upgrade path from migration table version ${v} to ${v + 1}`)
    }
    await upgradeFn(migrationsTable, db, localMigrations)
  }

  return { newDb: false }
}

const upgradeAsyncFunctions: Record<
  number,
  (migrationsTable: string, db: AsyncSQLiteDatabaseWithSession, localMigrations: MigrationMeta[]) => Promise<void>
> = {
  0: async (migrationsTable, db, localMigrations) => {
    const table = sql`${sql.identifier(migrationsTable)}`
    const dbRows = await db.session.all<SQLiteMigrationTableRow>(
      sql`SELECT id, hash, created_at FROM ${table} ORDER BY id ASC`,
    )
    const statements = buildSQLiteMigrationBackfillStatements(
      migrationsTable,
      prepareSQLiteMigrationBackfill(dbRows, localMigrations),
    )

    await db.transaction(async (tx) => {
      for (const statement of statements) {
        await tx.run(statement)
      }
    })
  },
}
