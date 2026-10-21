export * as BashTool from "./bash"

import path from "path"
import { ToolFailure } from "@novaclaw/llm"
import { ShellApproval } from "./shell-approval"
import { Duration, Effect, Layer, Schema } from "effect"
import { ChildProcess } from "effect/unstable/process"
import { AgentConfigStore } from "../agent-config-store"
import { HostExec } from "../host-exec"
import { Config } from "../config"
import { ConfigHarnessDrives } from "../config/harness-drives"
import { ImageShortcut } from "../session/runner/image-shortcut"
import { SettingsConfigStore } from "../settings-config-store"
import { makeLocationNode } from "../effect/app-node"
import { FSUtil } from "../fs-util"
import { Location } from "../location"
import { LocationMutation } from "../location-mutation"
import { Offline } from "../offline"
import { AppProcess } from "../process"
import { BashJobs } from "./bash-jobs"
import { MessengerStore } from "../messenger/store"
import { PermissionV2 } from "../permission"
import { PositiveInt } from "../schema"
import { attendedRoot, rootSessionType, stanceOf } from "../session/config-resolve"
import type { SessionV2 } from "../session"
import { SessionEffectiveConfig } from "../session/effective-config"
import { SessionStore } from "../session/store"
import { ToolRegistry } from "./registry"
import { Tool } from "./tool"
import { Tools } from "./tools"
import { DEFAULT_TIMEOUT_MS, JOB_WAIT_DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS } from "./bash-deadline"
import { displayPath } from "../util/path"

export { DEFAULT_TIMEOUT_MS, JOB_WAIT_DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS } from "./bash-deadline"

export const name = "bash"
export const MAX_CAPTURE_BYTES = 1024 * 1024

export const Input = Schema.Struct({
  title: Schema.String.pipe(Schema.optional).annotate({
    description:
      "One short line (3-8 words, imperative, no trailing period) saying what this command is FOR — " +
      'e.g. "Run the schema tests", "Find who reads this field", "Restart the dev server". This is the ' +
      "row's title in the transcript, so write what a colleague would need to understand it at a " +
      "glance; never the literal command when the intent is broader. Required unless this officer has " +
      "command captions switched off.",
  }),
  command: Schema.String.pipe(Schema.optional).annotate({
    description: "Shell command string to execute (omit when polling/controlling a job via `job`)",
  }),
  workdir: Schema.String.pipe(Schema.optional).annotate({
    description: "Working directory. Defaults to the active Location; relative paths resolve from that Location.",
  }),
  timeout: PositiveInt.pipe(Schema.optional).annotate({
    description: `Soft deadline in milliseconds (default ${DEFAULT_TIMEOUT_MS}; officer maximum defaults to ${MAX_TIMEOUT_MS} and is configurable). Larger requests are reduced to that maximum. A command that outlives it is NOT killed — it keeps running as a job and control returns to you. For \`action:"wait"\` this is how long to wait.`,
  }),
  background: Schema.Boolean.pipe(Schema.optional).annotate({
    description:
      "Start the command as a background job and return immediately with its job id. Use this for services and other work that should continue while you do something else. Commands using a real POSIX & operator are recognized and supervised the same way.",
  }),
  job: Schema.String.pipe(Schema.optional).annotate({
    description: "A job id previously returned by this tool (a command that outlived its soft deadline)",
  }),
  action: Schema.Literals(["status", "wait", "stop"]).pipe(Schema.optional).annotate({
    description: `With \`job\`: "status" (default) reports immediately; "wait" blocks up to \`timeout\` ms for completion; "stop" terminates the job.`,
  }),
})

const StructuredOutput = Schema.Struct({
  exit: Schema.Number.pipe(Schema.optional),
  truncated: Schema.Boolean,
  timeout: Schema.Boolean.pipe(Schema.optional),
  background: Schema.Boolean.pipe(Schema.optional),
  job: Schema.String.pipe(Schema.optional),
  running: Schema.Boolean.pipe(Schema.optional),
})

const Output = Schema.Struct({
  ...StructuredOutput.fields,
  output: Schema.String,
  warnings: Schema.Array(Schema.String).pipe(Schema.optional),
})

type Output = typeof Output.Type

const modelOutput = (output: Output) => {
  const warnings = output.warnings?.length
    ? `\n\nWarnings:\n${output.warnings.map((warning) => `- ${warning}`).join("\n")}`
    : ""
  const prefix = `${warnings.trimStart()}${warnings ? "\n\n" : ""}`
  if (output.running && output.job)
    return (
      `${prefix}${output.background ? "Started in the background" : "Still running after the soft deadline — the command was NOT killed"}; it continues as job "${output.job}". ` +
      `The output above is a partial capture. Do not conclude from it. ` +
      `Continue other work, or check on it: {"job": "${output.job}"} for an instant status, ` +
      `{"job": "${output.job}", "action": "wait", "timeout": 30000} to block up to 30 s for completion, ` +
      `{"job": "${output.job}", "action": "stop"} to terminate it.`
    )
  if (output.job !== undefined && output.exit === undefined && !output.running)
    return `${prefix}Job ${output.job} stopped without an exit code.`
  return `${prefix}Command exited with code ${output.exit}.`
}

const jobSnapshotOutput = (job: BashJobs.Snapshot): Output => ({
  output: job.output || "(no output yet)",
  truncated: job.truncated,
  job: job.id,
  running: job.running,
  ...(job.exit !== undefined ? { exit: job.exit } : {}),
})


const shellTokens = (command: string) => command.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) ?? []
const unquote = (value: string) => value.replace(/^(['"])(.*)\1$/, "$2")
const externalCommandDirectories = (command: string, cwd: string, shell: string) => {
  const directories = new Set<string>()
  for (const token of shellTokens(command)) {
    const value = ShellApproval.hostPath(unquote(token).replace(/[;,|&]+$/, ""), shell)
    if (!path.isAbsolute(value)) continue
    const resolved = path.resolve(value)
    if (FSUtil.contains(cwd, resolved)) continue
    directories.add(path.dirname(resolved))
  }
  return [...directories]
}

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const tools = yield* Tools.Service
    const mutation = yield* LocationMutation.Service
    const location = yield* Location.Service
    const fs = yield* FSUtil.Service
    const config = yield* Config.Service
    const settingsStore = yield* SettingsConfigStore.Service
    const permission = yield* PermissionV2.Service
    const bashJobs = yield* BashJobs.Service
    const sessions = yield* SessionStore.Service
    const effective = yield* SessionEffectiveConfig.Service

    const messengerStore = yield* MessengerStore.Service
    const offline = yield* Offline.Service
    const agentConfigs = yield* AgentConfigStore.Service

    const captionsCommands = (agent: string) =>
      Effect.gen(function* () {
        const declared = AgentConfigStore.fold((yield* agentConfigs.agents())[agent] ?? [])
        return declared?.toolLabels !== false
      })

    const chainHasHostileBinding = (sessionID: string): Effect.Effect<HostExec.Hostility> =>
      HostExec.chainHasHostileBinding(sessionID, {
        bindingsForSession: (id) => messengerStore.bindingsForSession(id),
        parentOf: (id) =>
          sessions.get(id as SessionV2.ID).pipe(Effect.map((session: SessionV2.Info | undefined) => session?.parentID)),
      })

    yield* tools
      .register({
        [name]: Tool.make({
          sideEffect: "external-unknown",
          description: `Execute one shell command string with the host user's filesystem, process, and network authority. Prefer the dedicated \`read\`/\`edit\`/\`glob\`/\`grep\` tools over cat/sed/find/grep — they page and report limits safely. Output is capped at ${Math.round(MAX_CAPTURE_BYTES / 1024 / 1024)} MB: when the result says it was truncated, do not conclude from the missing span — re-run narrower (grep/head/tail). The active Location is the default working directory. Relative workdir values resolve from that Location. External workdir values require external_directory approval; best-effort command-argument path warnings are advisory only. Set \`background:true\` to start a service or other concurrent command and get its job id immediately. A command using a real POSIX \`&\` operator is recognized and supervised as background work too. Otherwise timeout is a SOFT deadline in milliseconds (default: ${DEFAULT_TIMEOUT_MS}; officer maximum defaults to ${MAX_TIMEOUT_MS} and is configurable): a command that outlives it is NOT killed — it keeps running as a job and you get its id plus output-so-far. Poll with {"job": "<id>"}, block with {"job": "<id>", "action": "wait", "timeout": 30000}, or terminate with {"job": "<id>", "action": "stop"}. Never re-run a command that yielded to a job — poll the job instead. NovaClaw selects its supplied POSIX shell and keeps the owning shell alive until all child processes settle.`,
          input: Input,
          output: Output,
          structured: StructuredOutput,
          toStructuredOutput: ({ output }) => ({
            truncated: output.truncated,
            ...(output.exit === undefined ? {} : { exit: output.exit }),
            ...(output.timeout === undefined ? {} : { timeout: output.timeout }),
            ...(output.background === undefined ? {} : { background: output.background }),
            ...(output.job === undefined ? {} : { job: output.job }),
            ...(output.running === undefined ? {} : { running: output.running }),
          }),
          toModelOutput: ({ output }) => [
            { type: "text", text: output.output },
            { type: "text", text: modelOutput(output) },
          ],
          execute: (input, context) =>
            Effect.gen(function* () {
              if ((input.title ?? "").trim() === "" && (yield* captionsCommands(String(context.agent))))
                return yield* Effect.fail(
                  new ToolFailure({
                    message:
                      "Shell calls need a title. Give this command a short one (3-8 words) saying what it is " +
                      "for — e.g. \"Run the schema tests\" — then call again with the same arguments plus " +
                      "`title`.",
                  }),
                )
              if (input.job !== undefined) {
                context.commandLaunch?.succeeded()
                const action = input.action ?? "status"
                const job = yield* action === "stop"
                  ? bashJobs.stop(input.job, context.sessionID)
                  : action === "wait"
                    ? bashJobs.wait(input.job, context.sessionID, input.timeout ?? JOB_WAIT_DEFAULT_TIMEOUT_MS)
                    : bashJobs.status(input.job, context.sessionID)
                return jobSnapshotOutput(job)
              }
              if (!input.command)
                return yield* Effect.fail(
                  new ToolFailure({ message: "Provide `command` to run something, or `job` to check a running job." }),
                )
              const commandText = input.command

              if (ImageShortcut.isImageShortcut(commandText)) {
                const drives = ConfigHarnessDrives.resolve(Config.latest(yield* config.entries(), "harness_drives"))
                if (drives.imageShortcut)
                  return { output: ImageShortcut.refusal(commandText), truncated: false }
              }

              const source = {
                type: "tool" as const,
                messageID: context.assistantMessageID,
                callID: context.toolCallID,
              }
              const target = yield* mutation.resolve({
                path: input.workdir ?? ".",
                kind: "directory",
                readsContent: false,
              })

              const rootType = yield* rootSessionType(context.sessionID, (id) => sessions.get(id as SessionV2.ID))
              const hostileInput = yield* chainHasHostileBinding(context.sessionID)
              const resolvedConfig = yield* effective.resolve(context.sessionID)
              const safeMode = stanceOf("safeMode", resolvedConfig.safeMode)
              const backend = HostExec.probe()
              const jailDecision = HostExec.decide({ rootType, hostileInput, backend, safeMode })
              if (jailDecision === "deny")
                return yield* Effect.fail(
                  new ToolFailure({ message: HostExec.denyMessage(rootType, hostileInput, safeMode) }),
                )
              const humanCouldAnswer = jailDecision === "raw" && attendedRoot(rootType)

              const shell = HostExec.resolveShell()

              const external = target.externalDirectory
              if (external)
                yield* permission.assert({
                  ...LocationMutation.externalDirectoryPermission(external, "write"),
                  sessionID: context.sessionID,
                  agent: context.agent,
                  source,
                })
              const warnings = externalCommandDirectories(commandText, target.canonical, shell).map(
                (directory) =>
                  `Command argument references external directory ${path.join(directory, "*").replaceAll("\\", "/")}. Bash runs with host-user filesystem, process, and network authority; this scan is advisory only.`,
              )

              const approval = ShellApproval.analyze(commandText, shell)
              const background =
                input.background === true || (approval.status === "parsed" && approval.background === true)
              const approvalSegments = approval.status === "parsed" ? approval.segments : [commandText]
              for (const segment of approvalSegments)
                yield* permission.assert({
                  action: name,
                  resources: [segment],
                  save: [segment],
                  denyAliases: [commandText],
                  sessionID: context.sessionID,
                  agent: context.agent,
                  source,
                  ...(approval.status === "unparseable"
                    ? { minimumEffect: "ask" as const, metadata: { approvalReduction: approval.reason } }
                    : {}),
                })

              if (approval.status === "parsed")
                for (const redirect of approval.redirects) {
                  const authored = ShellApproval.hostPath(redirect.target, shell)
                  const redirectPath = path.isAbsolute(authored) ? authored : path.resolve(target.canonical, authored)
                  const redirectTarget = yield* mutation.resolve({
                    path: redirectPath,
                    kind: "file",
                    readsContent: false,
                  })
                  if (redirectTarget.externalDirectory)
                    yield* permission.assert({
                      ...LocationMutation.externalDirectoryPermission(redirectTarget.externalDirectory, "write"),
                      sessionID: context.sessionID,
                      agent: context.agent,
                      source,
                    })
                  const existed = yield* fs.stat(redirectTarget.canonical).pipe(
                    Effect.as(true),
                    Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(false)),
                  )
                  yield* permission.assert({
                    action: existed ? "write" : "create",
                    resources: [redirectTarget.resource],
                    targets: [{ resource: redirectTarget.resource, canonical: redirectTarget.canonical }],
                    attachmentPaths: [...(context.attachmentPaths ?? [])],
                    save: ["*"],
                    sessionID: context.sessionID,
                    agent: context.agent,
                    source,
                    metadata: { shellRedirect: true, append: redirect.append },
                    ...(existed ? { minimumEffect: "ask" as const } : {}),
                  })
                  if (!existed) {
                    const appeared = yield* fs.stat(redirectTarget.canonical).pipe(
                      Effect.as(true),
                      Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(false)),
                    )
                    if (appeared)
                      return yield* Effect.fail(
                        new ToolFailure({
                          message: `Redirect target appeared after approval: ${redirectTarget.resource}. Review it before running the command.`,
                        }),
                      )
                  }
                }

              if ((yield* fs.stat(target.canonical)).type !== "Directory")
                return yield* Effect.fail(
                  new Error(`Working directory is not a directory: ${displayPath(target.canonical)}`),
                )

              const egress = offline.egressEnv()
              const peerEnv: Record<string, string> = {}
              if (humanCouldAnswer) {
                const peers = ((yield* settingsStore.all()).instances ?? []) as ReadonlyArray<{
                  name: string
                  url: string
                  token?: string
                }>
                for (const peer of peers) {
                  const key = peer.name.toUpperCase().replace(/[^A-Z0-9]+/g, "_")
                  if (!key || !peer.url) continue
                  peerEnv[`NOVACLAW_INSTANCE_${key}_URL`] = peer.url
                  if (peer.token) peerEnv[`NOVACLAW_INSTANCE_${key}_TOKEN`] = peer.token
                }
              }
              const baseSpawn = {
                cwd: target.canonical,
                stdin: "ignore",
                detached: process.platform !== "win32",
                forceKillAfter: Duration.seconds(3),
              } as const
              const spawnPlan = HostExec.plan({
                shape: { kind: "shell-command", shell, command: commandText },
                cwd: target.canonical,
                worktree: location.directory,
                consent: humanCouldAnswer ? "per-command" : "none",
                rootType,
                hostileInput,
                backend,
                safeMode,
                egress,
                credentials: peerEnv,
              })
              if (spawnPlan.via === "none") return yield* Effect.fail(new ToolFailure({ message: spawnPlan.message }))
              const envOptions = spawnPlan.env.inherit
                ? Object.keys(spawnPlan.env.vars).length > 0
                  ? { env: spawnPlan.env.vars, extendEnv: true as const }
                  : {}
                : { env: spawnPlan.env.vars, extendEnv: false as const }
              const command =
                spawnPlan.via === "exec"
                  ? ChildProcess.make(spawnPlan.file, [...spawnPlan.args], { ...baseSpawn, ...envOptions })
                  : ChildProcess.make(spawnPlan.command, [], {
                      ...baseSpawn,
                      shell: spawnPlan.shell,
                      ...envOptions,
                    })
              const timeout = Math.max(
                0,
                Math.min(
                  input.timeout ?? DEFAULT_TIMEOUT_MS,
                  context.deadline?.expiresAt === undefined
                    ? Number.POSITIVE_INFINITY
                    : context.deadline.expiresAt - Date.now() - 50,
                ),
              )
              const { id } = yield* bashJobs.start({
                owner: context.sessionID,
                callID: context.toolCallID,
                command,
                commandText,
                maxOutputBytes: MAX_CAPTURE_BYTES,
              })
              context.commandLaunch?.succeeded()
              const job = yield* (
                background ? bashJobs.status(id, context.sessionID) : bashJobs.wait(id, context.sessionID, timeout)
              ).pipe(
                Effect.catchTag("BashJobs.NotFoundError", () => Effect.die("bash job vanished between start and wait")),
              )
              if (job.running) {
                return {
                  output: job.output,
                  truncated: job.truncated,
                  ...(background ? { background: true } : { timeout: true }),
                  job: job.id,
                  running: true,
                  ...(warnings.length ? { warnings } : {}),
                }
              }

              if (job.interrupted)
                return yield* new ToolFailure({
                  message: `${job.interruptionReason ?? "The user stopped this command."} The agent is still running; reassess the task and continue safely.`,
                })

              const output = job.output || "(no output)"
              const notice = job.truncated
                ? "[output capture truncated at the in-memory safety limit. This is a PARTIAL view — " +
                  "do not conclude anything from output you cannot see here. Re-run narrower " +
                  "(grep/head/tail, or filter to the relevant lines) to read the omitted span.]"
                : undefined
              return {
                ...(job.exit !== undefined ? { exit: job.exit } : {}),
                output: notice ? `${output}\n\n${notice}` : output,
                truncated: job.truncated,
                ...(warnings.length ? { warnings } : {}),
              }
            }).pipe(
              Effect.mapError((error) => {
                if (error instanceof ToolFailure) return error
                const denial = PermissionV2.denialMessage(error)
                if (denial) return new ToolFailure({ message: denial })
                if (error instanceof BashJobs.JobNotFoundError)
                  return new ToolFailure({
                    message: `No job "${error.id}" belongs to this session — it may have expired (finished jobs are kept ~10 minutes) or the id is wrong.`,
                  })
                if (error instanceof BashJobs.JobLimitError)
                  return new ToolFailure({
                    message: `This session already has ${error.limit} running jobs. Wait for one ({"job": "<id>", "action": "wait"}) or stop one ({"job": "<id>", "action": "stop"}) before starting another command.`,
                  })
                if (error instanceof BashJobs.JobLaunchError)
                  return new ToolFailure({
                    message: `Command failed to launch. Nothing is running and control has returned to you. ${error.reason}`,
                  })
                return new ToolFailure({
                  message: `Unable to execute command: ${input.command ?? input.job ?? "(no command)"}. ${error instanceof Error ? error.message : String(error)}`,
                })
              }),
            ),
        }),
      })
      .pipe(Effect.orDie)
  }),
)

export const node = makeLocationNode({
  name: "tool/bash",
  layer,
  deps: [
    ToolRegistry.node,
    LocationMutation.node,
    Location.node,
    FSUtil.node,
    AppProcess.node,
    Config.node,
    SettingsConfigStore.node,
    PermissionV2.node,
    BashJobs.node,
    SessionStore.node,
    SessionEffectiveConfig.node,
    MessengerStore.node,
    Offline.node,
    AgentConfigStore.node,
  ],
})
