import { DatabaseSync, type SQLInputValue } from "node:sqlite"
import { Duration } from "effect"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import { identity } from "effect/Function"
import * as Layer from "effect/Layer"
import * as Scope from "effect/Scope"
import * as Semaphore from "effect/Semaphore"
import * as Stream from "effect/Stream"
import * as Reactivity from "effect/unstable/reactivity/Reactivity"
import * as Client from "effect/unstable/sql/SqlClient"
import type { Connection } from "effect/unstable/sql/SqlConnection"
import { classifySqliteError, SqlError } from "effect/unstable/sql/SqlError"
import * as Statement from "effect/unstable/sql/Statement"
import { Sqlite } from "./sqlite"


const ATTR_DB_SYSTEM_NAME = "db.system.name"

const TypeId = "~@novaclaw/core/database/SqliteNode" as const
type TypeId = typeof TypeId

interface SqliteClient extends Client.SqlClient {
  readonly [TypeId]: TypeId
  readonly config: Config
  readonly loadExtension: (path: string) => Effect.Effect<void, SqlError>
  readonly updateValues: never
}

interface Config {
  readonly filename: string
  readonly readonly?: boolean
  readonly create?: boolean
  readonly readwrite?: boolean
  readonly disableWAL?: boolean
  readonly timeout?: number
  readonly allowExtension?: boolean
  readonly spanAttributes?: Record<string, unknown>
  readonly transformResultNames?: (str: string) => string
  readonly transformQueryNames?: (str: string) => string
}

interface SqliteConnection extends Connection {
  readonly loadExtension: (path: string) => Effect.Effect<void, SqlError>
}

const BUSY_RETRY_DEADLINE_MS = 30_000
const BUSY_RETRY_DELAY_MS = 20
const isBusyMessage = (message: string) =>
  /database is locked|database table is locked|SQLITE_BUSY|SQLITE_LOCKED/i.test(message)
const HOLD_REPORT_MS = 1_000
const TX_OPEN = /^\s*BEGIN\b/i
const TX_CLOSE = /^\s*(?:COMMIT|END|ROLLBACK)\b/i
const LOCK_TAKEN = /^\s*(?:INSERT|UPDATE|DELETE|REPLACE|CREATE|DROP|ALTER|VACUUM|REINDEX|ATTACH|DETACH)\b/i
const headOf = (query: string) => query.replace(/\s+/g, " ").trim().slice(0, 60)
const report = (line: string): void => void process.stderr.write(`${line}\n`)
const siteOf = (): string => {
  let fallback = ""
  for (const frame of (new Error().stack ?? "").split("\n")) {
    const match = /((?:\/|[A-Za-z]:[\\/])[^()\s]+?\.(?:ts|js)):(\d+):\d+/.exec(frame)
    if (match === null) continue
    const file = match[1]!.replace(/\\/g, "/")
    if (file.endsWith("/database/sqlite.node.ts")) continue
    const app = /packages\/(?:core|novaclaw|app)\/(?:src|test)\//.exec(file)
    if (app !== null) return `${file.slice(file.indexOf(app[0]))}:${match[2]}`
    if (fallback === "") fallback = `${file.split("/").slice(-2).join("/")}:${match[2]}`
  }
  return fallback === "" ? "unknown" : fallback
}
const isTransactionControl = (query: string) => /^\s*BEGIN\s+IMMEDIATE\b/i.test(query)
const busyFailure = <A>(
  error: unknown,
  deadline: number,
  again: () => Effect.Effect<A, SqlError>,
  retryable: boolean,
  statement: string,
  localHold: string,
): Effect.Effect<A, SqlError> => {
  const message = error instanceof Error ? error.message : String(error)
  const refusedMigrationDecision = !retryable && Sqlite.migrationInProgress()
  if (!refusedMigrationDecision && Date.now() < deadline && isBusyMessage(message))
    return Effect.sleep(Duration.millis(BUSY_RETRY_DELAY_MS)).pipe(Effect.andThen(Effect.suspend(again)))
  const site = siteOf()
  report(`[lock] refused stmt=${headOf(statement)} at=${site} localHold=${localHold} reason=${message}`)
  return Effect.fail(
    new SqlError({
      reason: classifySqliteError(error, {
        message: `Failed to execute statement: ${message} (${headOf(statement)} at ${site})`,
        operation: "execute",
      }),
    }),
  )
}

const make = (options: Config) =>
  Effect.gen(function* () {
    const native = (yield* Sqlite.Native) as DatabaseSync

    const compiler = Statement.makeCompilerSqlite(options.transformQueryNames)
    const transformRows = options.transformResultNames
      ? Statement.defaultTransforms(options.transformResultNames).array
      : undefined

    let txOpen = false
    let lockedAt = 0
    let lockedSite = ""
    const localHold = (): string => (lockedAt === 0 ? "none" : `${Date.now() - lockedAt}ms`)
    const settled = (query: string, at: number): void => {
      if (TX_CLOSE.test(query)) {
        txOpen = false
        const held = lockedAt === 0 ? 0 : Date.now() - lockedAt
        const site = lockedSite
        lockedAt = 0
        lockedSite = ""
        if (held >= HOLD_REPORT_MS) report(`[lock] released held=${held}ms site=${site}`)
        return
      }
      if (TX_OPEN.test(query)) {
        txOpen = true
        if (isTransactionControl(query)) {
          lockedAt = Date.now()
          lockedSite = siteOf()
        }
        return
      }
      if (!LOCK_TAKEN.test(query)) {
        const took = Date.now() - at
        if (took >= HOLD_REPORT_MS) report(`[sql] slow read took=${took}ms stmt=${headOf(query)} site=${siteOf()}`)
        return
      }
      if (txOpen) {
        if (lockedAt === 0) {
          lockedAt = Date.now()
          lockedSite = siteOf()
        }
        return
      }
      const held = Date.now() - at
      if (held >= HOLD_REPORT_MS) report(`[lock] autocommit held=${held}ms stmt=${headOf(query)} site=${siteOf()}`)
    }

    const run = (query: string, params: ReadonlyArray<unknown> = []) =>
      Effect.withFiber<Array<Record<string, unknown>>, SqlError>((fiber) => {
        const deadline = Date.now() + BUSY_RETRY_DEADLINE_MS
        const retryable = !isTransactionControl(query)
        const attempt = (): Effect.Effect<Array<Record<string, unknown>>, SqlError> => {
          const at = Date.now()
          const statement = native.prepare(query)
          statement.setReadBigInts(Context.get(fiber.context, Client.SafeIntegers))
          try {
            const rows = statement.all(...(params as SQLInputValue[])) as Array<Record<string, unknown>>
            settled(query, at)
            return Effect.succeed(rows)
          } catch (cause) {
            return busyFailure(cause, deadline, attempt, retryable, query, localHold())
          }
        }
        return Effect.suspend(attempt)
      })

    const runValues = (query: string, params: ReadonlyArray<unknown> = []) =>
      Effect.withFiber<ReadonlyArray<ReadonlyArray<unknown>>, SqlError>((fiber) => {
        const deadline = Date.now() + BUSY_RETRY_DEADLINE_MS
        const retryable = !isTransactionControl(query)
        const attempt = (): Effect.Effect<ReadonlyArray<ReadonlyArray<unknown>>, SqlError> => {
          const at = Date.now()
          const statement = native.prepare(query)
          statement.setReadBigInts(Context.get(fiber.context, Client.SafeIntegers))
          statement.setReturnArrays(true)
          try {
            const rows = statement.all(...(params as SQLInputValue[])) as unknown as ReadonlyArray<
              ReadonlyArray<unknown>
            >
            settled(query, at)
            return Effect.succeed(rows)
          } catch (cause) {
            return busyFailure(cause, deadline, attempt, retryable, query, localHold())
          }
        }
        return Effect.suspend(attempt)
      })

    const connection = identity<SqliteConnection>({
      execute(query, params, transformRows) {
        return transformRows ? Effect.map(run(query, params), transformRows) : run(query, params)
      },
      executeRaw(query, params) {
        return run(query, params)
      },
      executeValues(query, params) {
        return runValues(query, params)
      },
      executeUnprepared(query, params, transformRows) {
        return this.execute(query, params, transformRows)
      },
      executeStream() {
        return Stream.die("executeStream not implemented")
      },
      loadExtension: (path) =>
        Effect.try({
          try: () => native.loadExtension(path),
          catch: (cause) =>
            new SqlError({
              reason: classifySqliteError(cause, { message: "Failed to load extension", operation: "loadExtension" }),
            }),
        }),
    })

    const semaphore = yield* Semaphore.make(1)
    const acquirer = semaphore.withPermits(1)(Effect.succeed(connection))
    const transactionAcquirer = Effect.uninterruptibleMask(() =>
      Effect.acquireRelease(semaphore.take(1), () => semaphore.release(1)).pipe(Effect.as(connection)),
    )

    const client = Object.assign(
      (yield* Client.make({
        acquirer,
        compiler,
        transactionAcquirer,
        beginTransaction: "BEGIN IMMEDIATE",
        spanAttributes: [
          ...(options.spanAttributes ? Object.entries(options.spanAttributes) : []),
          [ATTR_DB_SYSTEM_NAME, "sqlite"],
        ],
        transformRows,
      })) as SqliteClient,
      {
        [TypeId]: TypeId,
        config: options,
        loadExtension: (path: string) => Effect.flatMap(acquirer, (_) => _.loadExtension(path)),
      },
    )

    return client
  })

export function readRowsSync(filename: string, query: string): Array<Record<string, unknown>> | undefined {
  try {
    const db = new DatabaseSync(filename, { readOnly: true })
    try {
      return db.prepare(query).all() as Array<Record<string, unknown>>
    } finally {
      db.close()
    }
  } catch {
    return undefined
  }
}

const nativeLayer = (config: Config) =>
  Layer.effect(
    Sqlite.Native,
    Effect.gen(function* () {
      const native = new DatabaseSync(config.filename, {
        readOnly: config.readonly,
        timeout: config.timeout,
        allowExtension: config.allowExtension,
        enableForeignKeyConstraints: true,
        open: true,
      })
      yield* Effect.addFinalizer(() => Effect.sync(() => native.close()))
      if (config.disableWAL !== true && config.readonly !== true) native.exec("PRAGMA journal_mode = WAL;")
      return native
    }),
  )

const sqliteLayer = (config: Config) => Layer.effect(Client.SqlClient, make(config))

export const layer = (config: Config) => {
  const native = nativeLayer(config)
  return Layer.merge(native, sqliteLayer(config).pipe(Layer.provide(native))).pipe(Layer.provide(Reactivity.layer))
}
