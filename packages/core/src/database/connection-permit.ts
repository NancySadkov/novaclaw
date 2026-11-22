export * as ConnectionPermit from "./connection-permit"

import { Duration, Effect, Exit, Semaphore } from "effect"
import { OpenSpans } from "../util/open-spans"

export const REPORT_AFTER_MS = 10_000
export const FAIL_AFTER_MS = 120_000

export interface Holder {
  readonly since: number
  readonly path: string
}

const holders = new Map<symbol, Holder>()

export const current = (): readonly Holder[] => [...holders.values()]

export class ConnectionHeldError extends Error {
  override readonly name = "ConnectionHeldError"
}

const callerPath = Effect.currentSpan.pipe(
  Effect.map((span) => OpenSpans.pathOf(span.spanId) ?? span.name),
  Effect.orElseSucceed(() => "an untraced caller"),
)

const describe = (holder: Holder | undefined, now: number) =>
  holder === undefined ? "nobody recorded" : `${holder.path} for ${now - holder.since} ms`

export const make = <A>(
  connection: A,
  options: {
    readonly reportAfterMs?: number
    readonly failAfterMs?: number
    readonly report?: (line: string) => void
  } = {},
) =>
  Effect.gen(function* () {
    const semaphore = yield* Semaphore.make(1)
    const key = Symbol("connection")
    const reportAfterMs = options.reportAfterMs ?? REPORT_AFTER_MS
    const failAfterMs = Math.max(reportAfterMs, options.failAfterMs ?? FAIL_AFTER_MS)
    const report = options.report ?? ((line: string) => process.stderr.write(`${line}\n`))
    interface Claim {
      held: boolean
      abandoned: boolean
    }
    const claimPermit = (claim: Claim) =>
      Effect.uninterruptibleMask((restore) =>
        restore(semaphore.take(1)).pipe(
          Effect.andThen(
            Effect.suspend(() => {
              if (claim.abandoned || claim.held) return semaphore.release(1)
              claim.held = true
              return Effect.void
            }),
          ),
        ),
      )
    const abandon = (claim: Claim) =>
      Effect.suspend(() => {
        claim.abandoned = true
        if (!claim.held) return Effect.void
        claim.held = false
        return semaphore.release(1)
      })
    const take = (claim: Claim, waiter: string) =>
      Effect.gen(function* () {
        const startedAt = Date.now()
        yield* claimPermit(claim).pipe(Effect.timeoutOption(Duration.millis(reportAfterMs)))
        if (claim.held) return
        report(
          `[sql] ${waiter} has waited ${Date.now() - startedAt} ms for the database connection, held by ${describe(holders.get(key), Date.now())}`,
        )
        yield* claimPermit(claim).pipe(Effect.timeoutOption(Duration.millis(failAfterMs - reportAfterMs)))
        if (claim.held) return
        return yield* Effect.die(
          new ConnectionHeldError(
            `${waiter} waited ${Date.now() - startedAt} ms for the database connection, held by ${describe(holders.get(key), Date.now())}`,
          ),
        )
      }).pipe(Effect.withSpan("sql connection wait"))
    const claimed = <B, E, R>(use: (claim: Claim, path: string) => Effect.Effect<B, E, R>) =>
      Effect.uninterruptibleMask((restore) =>
        Effect.flatMap(callerPath, (path) => {
          const claim: Claim = { held: false, abandoned: false }
          return restore(take(claim, path)).pipe(
            Effect.onExit((exit) => (Exit.isSuccess(exit) ? Effect.void : abandon(claim))),
            Effect.andThen(use(claim, path)),
          )
        }),
      )
    const acquirer = claimed((claim) => abandon(claim).pipe(Effect.as(connection)))
    const transactionAcquirer = Effect.acquireRelease(
      claimed((claim, path) =>
        Effect.sync(() => {
          holders.set(key, { since: Date.now(), path })
          return claim
        }),
      ),
      (claim) =>
        Effect.sync(() => {
          holders.delete(key)
        }).pipe(Effect.andThen(abandon(claim))),
    ).pipe(Effect.as(connection))
    return { acquirer, transactionAcquirer }
  })
