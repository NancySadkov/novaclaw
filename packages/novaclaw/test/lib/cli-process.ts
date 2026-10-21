import { test, type TestOptions } from "bun:test"
import { FSUtil } from "@novaclaw/core/fs-util"
import { AppProcess } from "@novaclaw/core/process"
import { Deferred, Duration, Effect, Layer, Schedule, Scope, Stream } from "effect"
import { FetchHttpClient, HttpClient } from "effect/unstable/http"
import { ChildProcess } from "effect/unstable/process"
import net from "node:net"
import path from "node:path"
import { TestLLMServer } from "./llm-server"
import { ConfigPermission } from "@novaclaw/core/config/permission"
import { testProviderConfig } from "./test-provider"
import { it } from "./effect"

const novaclawRoot = path.resolve(import.meta.dir, "../../")
const cliEntry = path.join(novaclawRoot, "src/index.ts")

export const testModelID = "test/test-model"

function fromBunStream(name: string, get: () => ReadableStream<Uint8Array>) {
  return Stream.fromReadableStream({
    evaluate: get,
    onError: (cause) => new Error(`${name} stream error: ${String(cause)}`),
  })
}

function forkStderrDrain(stream: ReadableStream<Uint8Array>, into: string[]) {
  return Effect.forkScoped(
    fromBunStream("stderr", () => stream).pipe(
      Stream.decodeText(),
      Stream.runForEach((chunk) => Effect.sync(() => into.push(chunk))),
      Effect.ignore({ log: true }),
    ),
  )
}

function isolatedEnv(home: string, configJson: string): Record<string, string> {
  return {
    NOVACLAW_TEST_HOME: home,
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, ".config"),
    XDG_DATA_HOME: path.join(home, ".local/share"),
    XDG_STATE_HOME: path.join(home, ".local/state"),
    XDG_CACHE_HOME: path.join(home, ".cache"),
    NOVACLAW_CONFIG_CONTENT: configJson,
    NOVACLAW_DISABLE_PROJECT_CONFIG: "1",
    NOVACLAW_PURE: "1",
    NOVACLAW_DISABLE_MODELS_FETCH: "1",
    NOVACLAW_AUTH_CONTENT: "{}",
  }
}

export type RunResult = {
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
  readonly outputDiscarded?: boolean
  readonly durationMs: number
}

export type RunHandle = {
  readonly interrupt: () => void
  readonly result: Effect.Effect<RunResult>
}

export type SpawnOpts = { readonly timeoutMs?: number; readonly env?: Record<string, string> }

export type RunOpts = SpawnOpts & {
  readonly model?: string
  readonly agent?: string
  readonly format?: "default" | "json"
  readonly command?: string
  readonly printLogs?: boolean
  readonly permission?: Record<string, "ask" | "allow" | "deny">
  readonly extraArgs?: string[]
  readonly stdin?: "ignore" | "held-open-pipe"
}

export type ServeOpts = SpawnOpts & {
  readonly port?: number
  readonly hostname?: string
  readonly supervise?: boolean
  readonly extraArgs?: string[]
  readonly readyTimeoutMs?: number
}

export type ServeHandle = {
  readonly url: string
  readonly hostname: string
  readonly port: number
  readonly childPID: number | undefined
  readonly stderr: () => string
  readonly stdout: () => string
  readonly waitForRestart: (
    previousPID: number,
    timeoutMs?: number,
  ) => Promise<{
    readonly pid: number
    readonly url: string
    readonly hostname: string
    readonly port: number
  }>
  readonly kill: () => void
  readonly exited: Promise<number>
}

export type NovaclawCli = {
  readonly run: (message: string, opts?: RunOpts) => Effect.Effect<RunResult>
  readonly startRun: (message: string, opts?: RunOpts) => Effect.Effect<RunHandle, never, Scope.Scope>
  readonly serve: (opts?: ServeOpts) => Effect.Effect<ServeHandle, Error, Scope.Scope>
  readonly spawn: (args: string[], opts?: SpawnOpts) => Effect.Effect<RunResult>
  readonly expectExit: (result: RunResult, expected: number, label?: string) => void
  readonly parseJsonEvents: (stdout: string) => Array<Record<string, unknown>>
}

export type CliFixture = {
  readonly llm: TestLLMServer["Service"]
  readonly home: string
  readonly novaclaw: NovaclawCli
}

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const probe = net.createServer()
    probe.once("error", reject)
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address()
      const port = typeof address === "object" && address !== null ? address.port : 0
      probe.close(() => (port === 0 ? reject(new Error("could not obtain a free port")) : resolve(port)))
    })
  })

export function withCliFixture<A, E>(
  fn: (input: CliFixture) => Effect.Effect<A, E, Scope.Scope | HttpClient.HttpClient>,
): Effect.Effect<A, E | unknown, Scope.Scope> {
  return Effect.gen(function* () {
    const llm = yield* TestLLMServer
    const fs = yield* FSUtil.Service
    const appProc = yield* AppProcess.Service

    const home = yield* fs.makeTempDirectory({ prefix: "oc-cli-" })
    yield* Effect.addFinalizer(() =>
      fs
        .remove(home, { recursive: true })
        .pipe(Effect.retry(Schedule.spaced("50 millis").pipe(Schedule.both(Schedule.recurs(20)))), Effect.ignore),
    )

    const configJson = JSON.stringify(testProviderConfig(llm.url))
    const env = isolatedEnv(home, configJson)
    let databaseSequence = 0
    const processEnv = (overrides?: Record<string, string>) => ({
      ...env,
      NOVACLAW_DB: overrides?.NOVACLAW_DB ?? path.join(home, `novaclaw-cli-test-${++databaseSequence}.db`),
      ...overrides,
    })

    const spawn = Effect.fn("novaclaw.spawn")(function* (args: string[], opts?: SpawnOpts) {
      const start = Date.now()
      const timeoutMs = opts?.timeoutMs ?? 45_000
      const command = ChildProcess.make("bun", ["run", "--conditions=browser", cliEntry, ...args], {
        cwd: home,
        env: processEnv(opts?.env),
        extendEnv: true,
        stdin: "ignore",
      })
      let killed = false
      const result = yield* appProc.run(command, { timeout: Duration.millis(timeoutMs) }).pipe(
        Effect.catchTag("AppProcessError", (err) => {
          killed = err.exitCode === undefined
          return Effect.succeed({
            command: err.command,
            exitCode: err.exitCode ?? -1,
            stdout: Buffer.alloc(0),
            stderr: Buffer.from((err.stderr ?? String(err.cause ?? err.message)) + "\n"),
            stdoutTruncated: false,
            stderrTruncated: false,
          } satisfies AppProcess.RunResult)
        }),
      )
      return {
        exitCode: result.exitCode,
        stdout: normalizeLines(result.stdout.toString()),
        stderr: normalizeLines(result.stderr.toString()),
        outputDiscarded: killed,
        durationMs: Date.now() - start,
      }
    })

    const runArgs = (message: string, opts?: RunOpts) => {
      const argv: string[] = ["run"]
      if (opts?.printLogs) argv.push("--print-logs")
      argv.push("--model", opts?.model ?? testModelID)
      if (opts?.agent) argv.push("--agent", opts.agent)
      if (opts?.format) argv.push("--format", opts.format)
      if (opts?.command) argv.push("--command", opts.command)
      if (opts?.extraArgs) argv.push(...opts.extraArgs)
      argv.push(message)
      return argv
    }

    const runOpts = (opts?: RunOpts): SpawnOpts | undefined => {
      if (!opts?.permission) return opts
      return {
        ...opts,
        env: {
          ...opts.env,
          NOVACLAW_CONFIG_CONTENT: JSON.stringify({
            ...testProviderConfig(llm.url),
            permissions: ConfigPermission.ruleset(opts.permission),
          }),
        },
      }
    }

    const run = (message: string, opts?: RunOpts): Effect.Effect<RunResult> => {
      return spawn(runArgs(message, opts), runOpts(opts))
    }

    const startRun = Effect.fn("novaclaw.startRun")(function* (message: string, opts?: RunOpts) {
      const start = Date.now()
      const options = runOpts(opts)
      const proc = yield* Effect.acquireRelease(
        Effect.sync(() =>
          Bun.spawn([process.execPath, "run", "--conditions=browser", cliEntry, ...runArgs(message, opts)], {
            cwd: home,
            env: { ...process.env, ...processEnv(options?.env) },
            stdin: opts?.stdin === "held-open-pipe" ? "pipe" : "ignore",
            stdout: "pipe",
            stderr: "pipe",
          }),
        ),
        (child) =>
          Effect.promise(() => {
            child.kill()
            return child.exited
          }).pipe(Effect.ignore),
      )
      const stdout = new Response(proc.stdout).text()
      const stderr = new Response(proc.stderr).text()

      return {
        interrupt: () => proc.kill("SIGINT"),
        result: Effect.promise(async () => ({
          exitCode: await proc.exited,
          stdout: normalizeLines(await stdout),
          stderr: normalizeLines(await stderr),
          durationMs: Date.now() - start,
        })),
      } satisfies RunHandle
    })

    const serve = Effect.fn("novaclaw.serve")(function* (opts?: ServeOpts) {
      const argv = ["serve"]
      if (!opts?.supervise) argv.push("--no-supervise")
      argv.push("--port", String(opts?.port ?? (yield* Effect.promise(freePort))))
      if (opts?.hostname) argv.push("--hostname", opts.hostname)
      if (opts?.extraArgs) argv.push(...opts.extraArgs)

      const proc = yield* Effect.acquireRelease(
        Effect.sync(() =>
          Bun.spawn([process.execPath, "run", "--conditions=browser", cliEntry, ...argv], {
            cwd: home,
            env: { ...process.env, ...processEnv(opts?.env) },
            stdout: "pipe",
            stderr: "pipe",
          }),
        ),
        (p) =>
          Effect.promise(() => {
            if (process.platform === "win32")
              Bun.spawnSync(["taskkill", "/pid", String(p.pid), "/f", "/t"], { stdout: "ignore", stderr: "ignore" })
            p.kill()
            return p.exited
          }).pipe(Effect.ignore),
      )

      const stderrChunks: string[] = []
      yield* forkStderrDrain(proc.stderr, stderrChunks)

      const readyRe = /listening on (http:\/\/([^\s:]+):(\d+))/
      const childRe = /\[supervise\] server child started \(pid (\d+)\)/
      type Ready = { url: string; hostname: string; port: number; pid: number | undefined }
      const ready: Ready[] = []
      const stdoutLines: string[] = []
      let lastChildPID: number | undefined
      const readyDeferred = yield* Deferred.make<Ready>()
      yield* Effect.forkScoped(
        fromBunStream("stdout", () => proc.stdout).pipe(
          Stream.decodeText(),
          Stream.splitLines,
          Stream.runForEach((line) => {
            stdoutLines.push(line)
            const child = line.match(childRe)
            if (child) lastChildPID = Number(child[1])
            const m = line.match(readyRe)
            if (!m) return Effect.void
            const item = { url: m[1], hostname: m[2], port: Number(m[3]), pid: lastChildPID }
            ready.push(item)
            return Deferred.succeed(readyDeferred, item)
          }),
          Effect.ignore({ log: true }),
        ),
      )

      const readyTimeoutMs = opts?.readyTimeoutMs ?? 15_000
      const match = yield* Deferred.await(readyDeferred).pipe(
        Effect.timeoutOrElse({
          duration: Duration.millis(readyTimeoutMs),
          orElse: () =>
            Effect.fail(
              new Error(
                `novaclaw serve did not become ready within ${readyTimeoutMs}ms\n` +
                  `stderr (last 2000):\n${stderrChunks.join("").slice(-2000)}`,
              ),
            ),
        }),
      )

      return {
        url: match.url,
        hostname: match.hostname,
        port: match.port,
        childPID: match.pid,
        stderr: () => stderrChunks.join(""),
        stdout: () => stdoutLines.join("\n"),
        waitForRestart: async (previousPID, timeoutMs = 15_000) => {
          const deadline = Date.now() + timeoutMs
          while (Date.now() < deadline) {
            const replacement = ready.find((item) => item.pid !== undefined && item.pid !== previousPID)
            if (replacement?.pid !== undefined) return { ...replacement, pid: replacement.pid }
            await new Promise((resolve) => setTimeout(resolve, 25))
          }
          throw new Error(
            `supervised serve did not replace child ${previousPID} within ${timeoutMs}ms\n` +
              `stdout (last 2000):\n${stdoutLines.join("\n").slice(-2000)}\n` +
              `stderr (last 2000):\n${stderrChunks.join("").slice(-2000)}`,
          )
        },
        kill: () => {
          proc.kill()
        },
        exited: proc.exited as Promise<number>,
      } satisfies ServeHandle
    })

    const novaclaw: NovaclawCli = { run, startRun, serve, spawn, expectExit, parseJsonEvents }

    return yield* fn({ llm, home, novaclaw })
    // FetchHttpClient is provided so test bodies can `yield* HttpClient.HttpClient`
    // and hit endpoints on `novaclaw.serve()` without rolling their own fetch.
  }).pipe(
    Effect.provide(
      Layer.mergeAll(TestLLMServer.layer, FetchHttpClient.layer, FSUtil.defaultLayer, AppProcess.defaultLayer),
    ),
  )
}

function parseJsonEvents(stdout: string): Array<Record<string, unknown>> {
  return stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>)
}

function normalizeLines(value: string) {
  return value.replaceAll("\r\n", "\n")
}

function expectExit(result: RunResult, expected: number, label = "novaclaw") {
  if (result.exitCode === expected) return
  const tail = (s: string, n: number) => (s.length > n ? "..." + s.slice(-n) : s)
  // eslint-disable-next-line no-console
  console.error(`[${label}] expected exit ${expected}, got ${result.exitCode} after ${result.durationMs}ms`)
  if (result.outputDiscarded) {
    // eslint-disable-next-line no-console
    console.error(
      `[${label}] ⚠️ the child was KILLED, so its stdout/stderr were DISCARDED by AppProcess.run — ` +
        `what follows is the harness's own message, NOT the child's output. To see what the child ` +
        `actually did, have it append to a file: a kill cannot empty one.`,
    )
  }
  // eslint-disable-next-line no-console
  console.error(`[${label}] stderr (last 2000):\n${tail(result.stderr, 2000)}`)
  // eslint-disable-next-line no-console
  console.error(`[${label}] stdout (last 500):\n${tail(result.stdout, 500)}`)
  throw new Error(`${label}: expected exit ${expected}, got ${result.exitCode}`)
}

export const cliIt = {
  live: <A, E>(
    name: string,
    body: (input: CliFixture) => Effect.Effect<A, E, Scope.Scope | HttpClient.HttpClient>,
    opts?: number | TestOptions,
  ) => it.live(name, () => withCliFixture(body), opts),
  concurrent: <A, E>(
    name: string,
    body: (input: CliFixture) => Effect.Effect<A, E, Scope.Scope | HttpClient.HttpClient>,
    opts?: number | TestOptions,
  ) =>
    (process.platform === "win32" ? test : test.concurrent)(
      name,
      () => Effect.runPromise(Effect.scoped(withCliFixture(body))),
      opts,
    ),
  skip: <A, E>(
    name: string,
    body: (input: CliFixture) => Effect.Effect<A, E, Scope.Scope | HttpClient.HttpClient>,
    opts?: number | TestOptions,
  ) => test.skip(name, () => Effect.runPromise(Effect.scoped(withCliFixture(body))), opts),
}
