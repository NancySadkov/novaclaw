export * as Download from "./download"

import { createHash } from "node:crypto"
import path from "path"
import { Cause, Duration, Effect, Exit, Option, Stream } from "effect"
import { HttpClient, HttpClientRequest } from "effect/unstable/http"
import { KeyedMutex } from "./effect/keyed-mutex"
import { FSUtil } from "./fs-util"

const HEX_SHA256 = /^[0-9a-f]{64}$/
const locks = KeyedMutex.makeUnsafe<string>()

export type Integrity = { readonly sha256: string } | { readonly transportOnly: true }

export interface Progress {
  readonly completed: number
  readonly total?: number
}

export interface Options {
  readonly url: string
  readonly destination: string
  readonly integrity: Integrity
  readonly stallTimeout?: Duration.Input
  readonly retries?: number
  readonly onProgress?: (progress: Progress) => Effect.Effect<void>
  readonly preservePartialOnInterrupt?: boolean
  readonly maxBytes?: number
}

export class DownloadError extends Error {
  readonly retryable: boolean
  readonly retryAfterMs?: number
  readonly oversize: boolean

  constructor(
    message: string,
    retryable = false,
    options?: ErrorOptions & { readonly oversize?: boolean; readonly retryAfterMs?: number },
  ) {
    super(message, options)
    this.name = "DownloadError"
    this.retryable = retryable
    this.oversize = options?.oversize ?? false
    if (options?.retryAfterMs !== undefined) this.retryAfterMs = options.retryAfterMs
  }
}

export const RETRY_BASE_MS = 500

export const RETRY_MAX_MS = 30_000

export const retryDelayMs = (attempt: number, retryAfterMs?: number): number => {
  if (retryAfterMs !== undefined && Number.isFinite(retryAfterMs) && retryAfterMs >= 0)
    return Math.min(retryAfterMs, RETRY_MAX_MS)
  return Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.min(20, Math.max(0, attempt)))
}

export const parseRetryAfterMs = (value: string | undefined, now: number): number | undefined => {
  if (value === undefined) return undefined
  const trimmed = value.trim()
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000
  if (!/^[A-Za-z]{3,9},/.test(trimmed)) return undefined
  const at = Date.parse(trimmed)
  return Number.isNaN(at) ? undefined : Math.max(0, at - now)
}

const retrying = (transfer: Effect.Effect<void, DownloadError>, retries: number) =>
  Effect.gen(function* () {
    for (let attempt = 0; ; attempt++) {
      const exit = yield* Effect.exit(transfer)
      if (Exit.isSuccess(exit)) return
      const failure = Option.getOrUndefined(Cause.findErrorOption(exit.cause))
      if (
        failure === undefined ||
        !(failure instanceof DownloadError) ||
        !failure.retryable ||
        attempt >= retries
      )
        return yield* Effect.failCause(exit.cause)
      yield* Effect.sleep(Duration.millis(retryDelayMs(attempt, failure.retryAfterMs)))
    }
  })

const expectedDigest = (integrity: Integrity) => ("sha256" in integrity ? integrity.sha256.toLowerCase() : undefined)

const hashFile = Effect.fn("Download.hashFile")(function* (filePath: string) {
  const fs = yield* FSUtil.Service
  const hash = createHash("sha256")
  yield* Effect.scoped(
    Effect.gen(function* () {
      const file = yield* fs.open(filePath, { flag: "r" })
      while (true) {
        const chunk = yield* file.readAlloc(1024 * 1024)
        if (chunk._tag === "None") break
        hash.update(chunk.value)
      }
    }),
  )
  return hash.digest("hex")
})

const contentRange = (value: string | undefined) => {
  const match = value?.match(/^bytes (\d+)-(\d+)\/(\d+|\*)$/)
  if (match == null) return undefined
  return {
    start: Number(match[1]),
    end: Number(match[2]),
    total: match[3] === "*" ? undefined : Number(match[3]),
  }
}

const toFileUnlocked = Effect.fn("Download.toFileUnlocked")(function* (options: Options) {
  const fs = yield* FSUtil.Service
  const http = yield* HttpClient.HttpClient
  const digest = expectedDigest(options.integrity)
  if (digest !== undefined && !HEX_SHA256.test(digest)) {
    return yield* Effect.fail(
      new DownloadError(`refusing to download ${options.url}: expected SHA-256 is missing or malformed`),
    )
  }

  if (yield* fs.isFile(options.destination)) {
    if (digest === undefined || (yield* hashFile(options.destination)) === digest) return options.destination
    yield* fs.remove(options.destination, { force: true })
  }

  yield* fs.ensureDir(path.dirname(options.destination))
  const partial = `${options.destination}.partial-${digest ?? createHash("sha256").update(options.url).digest("hex").slice(0, 16)}`
  const progress = options.onProgress ?? (() => Effect.void)

  const transfer = Effect.gen(function* () {
    if (digest === undefined) yield* fs.remove(partial, { force: true }).pipe(Effect.ignore)
    const info = yield* fs.stat(partial).pipe(Effect.orElseSucceed(() => undefined))
    const offset = info?.type === "File" ? Number(info.size) : 0
    const request = (
      offset === 0
        ? HttpClientRequest.get(options.url)
        : HttpClientRequest.get(options.url).pipe(HttpClientRequest.setHeader("range", `bytes=${offset}-`))
    ).pipe(HttpClientRequest.setHeader("accept-encoding", "identity"))
    const response = yield* http
      .execute(request)
      .pipe(
        Effect.mapError(
          (error) => new DownloadError(`download request failed for ${options.url}`, true, { cause: error }),
        ),
      )
    if (response.status === 416 && offset > 0) {
      yield* fs.remove(partial, { force: true }).pipe(Effect.ignore)
      return yield* Effect.fail(
        new DownloadError(`server rejected the saved byte range for ${options.url}; restarting`, true),
      )
    }
    if (response.status < 200 || response.status >= 300) {
      const retryable = response.status === 408 || response.status === 429 || response.status >= 500
      const after = retryable ? parseRetryAfterMs(response.headers["retry-after"], Date.now()) : undefined
      return yield* Effect.fail(
        new DownloadError(
          `download request for ${options.url} returned HTTP ${response.status}`,
          retryable,
          after === undefined ? undefined : { retryAfterMs: after },
        ),
      )
    }

    const encoding = response.headers["content-encoding"]
    if (digest !== undefined && encoding !== undefined && encoding !== "identity") {
      return yield* Effect.fail(
        new DownloadError(
          `refusing encoded response for ${options.url}: byte ranges and the pinned digest require identity encoding`,
        ),
      )
    }

    const range = contentRange(response.headers["content-range"])
    if (response.status === 206 && (range === undefined || range.start !== offset)) {
      yield* fs.remove(partial, { force: true }).pipe(Effect.ignore)
      return yield* Effect.fail(
        new DownloadError(`invalid resume response for ${options.url}: expected byte ${offset}; restarting`, true),
      )
    }
    const resumed = response.status === 206 && offset > 0
    const completedAtStart = resumed ? offset : 0
    const length = Number(response.headers["content-length"])
    const total = range?.total ?? (Number.isSafeInteger(length) && length >= 0 ? completedAtStart + length : undefined)
    const tooLarge = (seen: number) =>
      new DownloadError(
        `download refused for ${options.url}: ${seen} bytes exceeds the ${options.maxBytes} byte limit`,
        false,
        { oversize: true },
      )
    if (options.maxBytes !== undefined && total !== undefined && total > options.maxBytes) {
      yield* fs.remove(partial, { force: true }).pipe(Effect.ignore)
      return yield* Effect.fail(tooLarge(total))
    }
    let completed = completedAtStart
    yield* progress({ completed, ...(total === undefined ? {} : { total }) })

    yield* Effect.scoped(
      Effect.gen(function* () {
        const file = yield* fs.open(partial, { flag: resumed ? "a" : "w" })
        yield* response.stream.pipe(
          Stream.timeoutOrElse({
            duration: options.stallTimeout ?? Duration.seconds(30),
            orElse: () => Stream.fail(new DownloadError(`download stalled while reading ${options.url}`, true)),
          }),
          Stream.mapEffect((chunk) => {
            completed += chunk.byteLength
            return options.maxBytes !== undefined && completed > options.maxBytes
              ? Effect.fail(tooLarge(completed))
              : Effect.succeed(chunk)
          }),
          Stream.runForEach((chunk) =>
            file.writeAll(chunk).pipe(Effect.andThen(progress({ completed, ...(total === undefined ? {} : { total }) }))),
          ),
          Effect.mapError((error) =>
            error instanceof DownloadError
              ? error
              : new DownloadError(`download stream failed for ${options.url}`, true, { cause: error }),
          ),
        )
        yield* file.sync
      }),
    )

    if (total !== undefined && completed !== total) {
      return yield* Effect.fail(
        new DownloadError(`download ended early for ${options.url}: received ${completed} of ${total} bytes`, true),
      )
    }
  })

  const retries = Math.max(0, Math.floor(options.retries ?? 2))
  const result = transfer.pipe(
    Effect.mapError((error) =>
      error instanceof DownloadError
        ? error
        : new DownloadError(`download failed for ${options.url}`, true, { cause: error }),
    ),
    (effect) => retrying(effect, retries),
    Effect.andThen(
      Effect.gen(function* () {
        if (!(yield* fs.isFile(partial)))
          return yield* Effect.fail(new DownloadError(`download produced no file: ${options.url}`))
        if (digest !== undefined) {
          const actual = yield* hashFile(partial)
          if (actual !== digest) {
            yield* fs.remove(partial, { force: true }).pipe(Effect.ignore)
            return yield* Effect.fail(
              new DownloadError(`refusing ${options.url}: SHA-256 mismatch — expected ${digest}, got ${actual}`),
            )
          }
        }
        yield* fs.rename(partial, options.destination)
        return options.destination
      }),
    ),
  )

  return yield* result.pipe(
    Effect.tapError((error) =>
      error instanceof DownloadError && error.oversize
        ? fs.remove(partial, { force: true }).pipe(Effect.ignore)
        : Effect.void,
    ),
    Effect.onInterrupt(() =>
      options.preservePartialOnInterrupt && digest !== undefined
        ? Effect.void
        : fs.remove(partial, { force: true }).pipe(Effect.ignore),
    ),
  )
})

export const toFile = Effect.fn("Download.toFile")(function* (options: Options) {
  return yield* locks.withLock(options.destination)(toFileUnlocked(options))
})
