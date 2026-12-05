import { cmd } from "./cmd"
import { CliError } from "../effect-cmd"
import { resolveNetworkOptionsNoConfig } from "../network"
import type { NetworkOptions } from "../network-options"
import { StartupFaultServer } from "@novaclaw/core/startup-fault-server"
import { StartingResponder } from "@novaclaw/core/starting-responder"
import { StartupProgress } from "@novaclaw/core/startup-progress"
import type { StartupFault } from "@novaclaw/schema/startup-fault"

import { withServerOptions, applyCredentialOptions, warnOnIgnoredEnv } from "../credential-options"
import { Flag } from "@novaclaw/core/flag/flag"

import { killTreeSync } from "@novaclaw/core/util/kill-tree"
import { CommandSpec } from "../command-spec"
import { ServeChildCommand } from "../serve-child-command"
import { MaxUptime } from "@novaclaw/core/util/max-uptime"

import { ServeLiveness } from "../serve-liveness"
import { InstanceLock } from "@novaclaw/core/database/instance-lock"

import { FAST_CRASH_GIVEUP, FAST_CRASH_MS, SLOW_CRASH_GIVEUP, initialSuperviseState, superviseDecision } from "../supervise"
import { ExitIntent } from "../exit-intent"
import { Global } from "@novaclaw/core/global"
import { ServeOutput } from "../serve-output"
import { SessionWorkerCommand } from "../../session-worker/command"
import { InstanceClock } from "@novaclaw/core/instance-clock"
import path from "node:path"

export const serverLogFile = () => path.join(Global.Path.log, "server.log")

const output = ServeOutput.make(ServeOutput.toParentAndFile(serverLogFile))
const { say, warn } = output

const treeKill = (proc: ReturnType<typeof Bun.spawn> | undefined) => {
  if (!proc || proc.killed) return
  killTreeSync(proc.pid)
}

const superviseLoop = async (
  maxUptimeMs: number,
): Promise<{ outcome: "clean" | "giveup"; fault?: StartupFault.Fault; url?: URL }> => {
  let current: ReturnType<typeof Bun.spawn> | undefined
  let stopping = false
  let state = initialSuperviseState
  let starts = 0
  let healthKills = 0
  let monitorAbort: AbortController | undefined
  let unresponsive = false
  let childTail = StartupFaultServer.tail()
  const ROTATION_GAP_MS = 1_000
  const STARTUP_GRACE_MS = 60_000
  let childURL: URL | undefined
  const stopMonitor = () => {
    monitorAbort?.abort()
    monitorAbort = undefined
  }
  const shutdown = () => {
    if (stopping) return
    stopping = true
    stopMonitor()
    treeKill(current)
  }
  const gracefulShutdown = async () => {
    if (stopping) return
    stopMonitor()
    if (childURL && current && !current.killed) {
      const released = await ServeLiveness.requestStop(childURL, Flag.NOVACLAW_SERVER_PASSWORD)
      if (!released) warn("[supervise] child did not confirm release before the deadline — killing anyway")
    }
    shutdown()
  }
  const stopWith = (intent: ExitIntent.Intent) =>
    void gracefulShutdown()
      .then(output.flush)
      .finally(() => process.exit(ExitIntent.settle(intent, 0)))
  process.on("SIGINT", () => stopWith({ kind: "shutdown" }))
  process.on("SIGTERM", () => stopWith({ kind: "shutdown" }))
  process.on("exit", shutdown)

  const cmd = ServeChildCommand.current()
  for (;;) {
    const startedAt = Date.now()
    unresponsive = false
    monitorAbort = undefined
    let rotating = false
    const rotate = async () => {
      if (stopping || child !== current) return
      if (!MaxUptime.shouldRotate({ startedAt, now: Date.now(), maxUptimeMs })) return
      rotating = true
      unresponsive = false
      stopMonitor()
      say(`[supervise] max uptime reached (${Math.round(maxUptimeMs / 3_600_000)}h) — rotating the server`)
      if (childURL && child === current && !child.killed) {
        const released = await ServeLiveness.requestStop(childURL, Flag.NOVACLAW_SERVER_PASSWORD)
        if (!released) warn("[supervise] rotation: child did not confirm release before the deadline")
      }
      if (!stopping && child === current) treeKill(child)
    }
    const rotationTimer = maxUptimeMs > 0 ? setTimeout(() => void rotate(), maxUptimeMs) : undefined
    childTail = StartupFaultServer.tail()
    const child = Bun.spawn(cmd, {
      stdin: "inherit",
      stdout: "pipe",
      stderr: "pipe",
      env: {
        ...ExitIntent.childEnv(process.env),
        [InstanceLock.SUPERVISED_CHILD_ENV]: "1",
        NOVACLAW_SUPERVISOR_STARTS: String((starts += 1)),
        NOVACLAW_SUPERVISOR_HEALTH_KILLS: String(healthKills),
      },
    })
    current = child
    void output.forward(child.stdout, "out", (line) => {
      if (monitorAbort) return
      const healthURL = ServeLiveness.probeURLFromListenLine(line)
      if (!healthURL) return
      childURL = healthURL
      monitorAbort = new AbortController()
      void ServeLiveness.monitor({
        signal: monitorAbort.signal,
        check: () => ServeLiveness.probe(healthURL, Flag.NOVACLAW_SERVER_PASSWORD),
        onUnresponsive: (failures) => {
          if (stopping || child !== current) return
        const livedMs = Date.now() - startedAt
        if (livedMs < STARTUP_GRACE_MS) {
          warn(
            `[supervise] server missed ${failures} health checks ${Math.round(livedMs / 1000)}s after start ` +
              `— inside the ${STARTUP_GRACE_MS / 1000}s startup window, not terminating`,
          )
          return
        }
        unresponsive = true
        healthKills += 1
          warn(`[supervise] server missed ${failures} health checks — terminating the hung process`)
          treeKill(child)
        },
      })
    }).catch((error) => warn(`[supervise] failed to read server stdout: ${String(error)}`))
    void output.forward(child.stderr, "err", (line) => childTail.push(line))
    say(`[supervise] server child started (pid ${current.pid})`)
    const code = await current.exited
    if (rotationTimer) clearTimeout(rotationTimer)
    stopMonitor()
    current = undefined
    childURL = undefined
    if (stopping) return { outcome: "clean" }
    if (rotating) {
      say("[supervise] rotated cleanly — restarting the server")
      state = initialSuperviseState
      await new Promise((resolve) => setTimeout(resolve, ROTATION_GAP_MS))
      continue
    }
    if (unresponsive) {
      warn("[supervise] the child stopped answering its health probe — restarting it")
      state = initialSuperviseState
      await new Promise((resolve) => setTimeout(resolve, ROTATION_GAP_MS))
      continue
    }
    const decision = superviseDecision(state, {
      code: unresponsive || code === 0 ? 1 : code,
      aliveMs: Date.now() - startedAt,
    })
    if (decision.action === "stop-clean") {
      say("[supervise] server exited cleanly — not restarting")
      return { outcome: "clean" }
    }
    if (decision.action === "giveup") {
      warn(
        `[supervise] crash loop — ${FAST_CRASH_GIVEUP} consecutive exits within ${FAST_CRASH_MS / 1000}s, ` +
          `or ${SLOW_CRASH_GIVEUP} that each lived past that — giving up. ` +
          `Check the log above for the cause (an occupied port stays occupied), then run \`nova-cli serve\` again.`,
      )
      return { outcome: "giveup", fault: childTail.fault(), url: childURL }
    }
    warn(`[supervise] server exited (code ${code}) — restarting in ${decision.delayMs / 1000}s`)
    await new Promise((resolve) => setTimeout(resolve, decision.delayMs))
    state = decision.next
  }
}


function publishAddress(
  args: NetworkOptions,
  announced: URL | undefined,
): { hostname: string; port: number } | undefined {
  const resolved = resolveNetworkOptionsNoConfig(args)
  const port = announced ? Number(announced.port) : resolved.port
  return port > 0 ? { hostname: resolved.hostname, port } : undefined
}

const startingAddress = (args: NetworkOptions): { hostname: string; port: number } => {
  const resolved = resolveNetworkOptionsNoConfig(args)
  const explicit = process.argv.some((arg) => arg === "--port" || arg.startsWith("--port="))
  return { hostname: resolved.hostname, port: explicit ? resolved.port : 0 }
}

async function publishStartupFault(
  args: NetworkOptions,
  fault: StartupFault.Fault | undefined,
  announced: URL | undefined,
): Promise<StartupFaultServer.Publication | undefined> {
  if (Flag.NOVACLAW_CLIENT === "cli" || fault === undefined) return undefined
  const address = publishAddress(args, announced)
  if (address === undefined) return undefined
  const publication = await StartupFaultServer.publish({
    ...address,
    fault,
    onNote: (message) => warn(`[supervise] ${message}`),
  })
  if (publication === undefined) return undefined
  warn(
    `[supervise] the instance cannot serve, and is answering on ${publication.url} with the reason above so a ` +
      `client can read it. Fix the cause, then stop this process (Ctrl+C) and start it again.`,
  )
  return publication
}

export const ServeCommand = cmd({
  ...CommandSpec.serve,
  builder: (yargs) =>
    withServerOptions(yargs)
      .option("supervise", {
        type: "boolean",
        default: true,
        describe: "restart the server automatically if it crashes (--no-supervise runs it bare)",
      })
      .option("worker-runtime", {
        type: "string",
        describe:
          "run session workers under this Node-compatible executable (the desktop passes its own Electron " +
          "binary, run as Node); requires --worker-entry",
      })
      .option("worker-entry", {
        type: "string",
        describe: "the Node session worker script that --worker-runtime runs",
      })
      .option("simulated-clock", {
        type: "boolean",
        default: false,
        describe:
          "developer instances only: let PUT /api/clock move the time colleagues live by, for tests that span months",
      })
      .option("max-uptime", {
        type: "string",
        default: "24h",
        describe:
          "restart the server after this long regardless of health, to bound an unfound leak " +
          "(e.g. 24h, 90m, 7d; a bare number is milliseconds; 'off' disables)",
      }),

  async handler(args) {
    try {
      applyCredentialOptions(args)
      warnOnIgnoredEnv()
      if (process.env[InstanceLock.SUPERVISED_CHILD_ENV] !== "1") {
        try {
          InstanceLock.claim()
        } catch (error) {
          throw new CliError({ message: error instanceof Error ? error.message : String(error), exitCode: 1 })
        }
      }
      if (args.supervise) {
        let maxUptimeMs: number
        try {
          maxUptimeMs = MaxUptime.parseMaxUptime((args as { maxUptime?: string }).maxUptime)
        } catch (error) {
          throw new CliError({ message: error instanceof Error ? error.message : String(error), exitCode: 1 })
        }
        if (maxUptimeMs > 0)
          say(`[supervise] restarting the server every ${Math.round(maxUptimeMs / 3_600_000)}h regardless of health`)
        const outcome = await superviseLoop(maxUptimeMs)
        if (outcome.outcome === "giveup") {
          const publication = await publishStartupFault(args, outcome.fault, outcome.url)
          if (publication) {
            await new Promise(() => {})
          }
          await output.flush()
          throw new CliError({ message: "server crash loop — supervision gave up", exitCode: 1 })
        }
        await output.flush()
        return
      }
      if ((args as { simulatedClock?: boolean }).simulatedClock === true) InstanceClock.allow()
      const workerRuntime = (args as { workerRuntime?: string }).workerRuntime
      const workerEntry = (args as { workerEntry?: string }).workerEntry
      if ((workerRuntime === undefined) !== (workerEntry === undefined))
        throw new CliError({ message: "--worker-runtime and --worker-entry must be given together", exitCode: 1 })
      if (workerRuntime !== undefined && workerEntry !== undefined)
        SessionWorkerCommand.useNodeWorker({ runtime: workerRuntime, entry: workerEntry })
      const starting = await StartingResponder.start({
        ...startingAddress(args),
        onNote: (message) => console.error(`[startup] ${message}`),
      })
      StartupProgress.beat("loading the server")
      const { run } = await import("./serve-runtime").catch(async (error: unknown) => {
        await starting.release()
        throw error
      })
      StartupProgress.beat("opening the database")
      await run(args, starting).finally(() => starting.release())
    } catch (error) {
      output.record(`startup failed: ${error instanceof Error ? error.message : String(error)}`)
      await output.flush()
      throw error
    }
  },
})
