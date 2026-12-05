export * as ToolRegistry from "./registry"

import {
  ToolFailure,
  ToolOutput,
  ToolRuntime,
  resolveToolName,
  type ToolCall,
  type ToolDefinition,
  type ToolResultValue,
} from "@novaclaw/llm"
import { Context, Effect, Layer, Scope } from "effect"
import { AgentV2 } from "../agent"
import { SessionMessage } from "../session/message"
import { SessionSchema } from "../session/schema"
import { ToolOutputStore } from "../tool-output-store"
import { ToolCatalogue } from "../tool-catalogue"
import { ToolPolicyGate } from "../tool-policy-gate"
import { Wildcard } from "../util/wildcard"
import { ApplicationTools } from "./application-tools"
import { ExternalToolSource } from "./external-tool-source"
import {
  definition,
  isDeferred,
  outputPreview,
  settle,
  sideEffect,
  validateRegistration,
  type AnyTool,
  type Context as ToolContext,
  type RegistrationError,
} from "./tool"
import { Tools } from "./tools"
import { makeLocationNode } from "../effect/app-node"
import { ToolDeadline } from "../tool-deadline"
import { Token } from "../util/token"
import { NudgeService } from "../nudge-service"

export const nativeDefinitions = (definitions: ReadonlyArray<ToolDefinition>, budget?: number): ToolDefinition[] => {
  if (
    budget === undefined ||
    !definitions.some((tool) => tool.name === "tool_search") ||
    !definitions.some((tool) => tool.name === "tool_call")
  )
    return [...definitions]
  const always = new Set(["tool_search", "tool_call", "colleague", "coordination", "todowrite", "memo_set", "memo_clear", "exit"])
  const priority = [
    "tool_search",
    "tool_call",
    "colleague",
    "coordination",
    "projects",
    "todowrite",
    "memo_set",
    "memo_clear",
    "exit",
  ]
  const rank = (name: string) => (priority.includes(name) ? priority.indexOf(name) : priority.length)
  const selected = new Set<string>()
  let used = 2
  for (const tool of [...definitions].sort((a, b) => rank(a.name) - rank(b.name))) {
    const cost = Token.estimateStructured(tool)
    if (always.has(tool.name) || used + cost <= budget) {
      used += cost
      selected.add(tool.name)
    }
  }
  return definitions.filter((tool) => selected.has(tool.name))
}

export type ExecuteInput = {
  readonly sessionID: SessionSchema.ID
  readonly agent: AgentV2.ID
  readonly assistantMessageID: SessionMessage.ID
  readonly model?: ToolContext["model"]
  readonly attachmentPaths?: ReadonlySet<string>
  readonly directory?: string
  readonly imageBudget?: ToolContext["imageBudget"]
  readonly call: ToolCall
  readonly timing?: ToolContext["timing"]
}

export interface Interface {
  readonly catalogue: () => Effect.Effect<ReadonlyArray<ToolCatalogue.Source>>
  readonly materialize: (
    offered?: (name: string) => boolean,
    discovered?: ReadonlySet<string>,
    variantOf?: (name: string) => string | undefined,
    nativeBudgetTokens?: number,
    redirect?: Redirect,
  ) => Effect.Effect<Materialization>
  readonly register: (tools: Readonly<Record<string, AnyTool>>) => Effect.Effect<void, RegistrationError, Scope.Scope>
}

export interface Materialization {
  readonly definitions: ReadonlyArray<ToolDefinition>
  readonly sideEffects: Readonly<Record<string, import("./tool").SideEffectClass>>
  readonly deferred: ReadonlyArray<ToolCatalogue.Source>
  readonly settle: (input: ExecuteInput) => Effect.Effect<Settlement, ToolOutputStore.Error>
}

export interface Settlement {
  readonly result: ToolResultValue
  readonly output?: ToolOutput
  readonly outputPaths?: ReadonlyArray<string>
  readonly semanticSummarySource?: {
    readonly output: ToolOutput
    readonly artifacts: ReadonlyArray<ToolOutputStore.OutputArtifact>
  }
  readonly halted?: boolean
}

export class Service extends Context.Service<Service, Interface>()("@novaclaw/v2/ToolRegistry") {}


const boundedNameList = (names: ReadonlyArray<string>): string => {
  const shown: Array<string> = []
  let budget = ToolRuntime.UNKNOWN_TOOL_LIST_BUDGET
  for (const candidate of names) {
    budget -= candidate.length + 2
    if (budget < 0 && shown.length > 0) break
    shown.push(candidate)
  }
  return shown.length === names.length
    ? shown.join(", ")
    : `${shown.join(", ")}, and ${names.length - shown.length} more`
}

export type Availability = boolean | { readonly unavailable: string }

export const MAX_SAME_CALLS = 16

export const repeatGuard = (limit = MAX_SAME_CALLS) => {
  const seen = new Map<string, number>()
  return <E, R>(
    call: { readonly name: string; readonly input: unknown },
    run: () => Effect.Effect<Settlement, E, R>,
  ): Effect.Effect<Settlement, E, R> => {
    const key = `${call.name}\x00${JSON.stringify(call.input) ?? ""}`
    const count = seen.get(key) ?? 0
    if (count >= limit)
      return Effect.succeed({
        result: {
          type: "error",
          value: `Not run: this exact ${call.name} call already ran ${limit} times in this reply. Repeating it changes nothing; do something different or answer.`,
        },
      })
    seen.set(key, count + 1)
    return run().pipe(
      Effect.tap((settled) =>
        Effect.sync(() => {
          if (settled.result.type === "error") seen.set(key, (seen.get(key) ?? 1) - 1)
        }),
      ),
    )
  }
}

export type Redirect = (
  name: string,
  input: unknown,
) => Effect.Effect<{ readonly ran: boolean; readonly text: string }> | undefined

const whyUnavailable = (availability: Availability): string | undefined =>
  availability === true
    ? undefined
    : availability === false
      ? "It is switched off on this instance."
      : availability.unavailable

const unavailableToolMessage = (name: string, reason: string) =>
  `${name} is part of this instance but cannot be used right now: ${reason} Nothing ran. ` +
  `No other tool does its work, so do not search for a replacement; say what is needed, or call it again once that has changed.`

const availabilityOf = new WeakMap<AnyTool, Effect.Effect<Availability>>()
const deferredDispatchers = new WeakSet<AnyTool>()

export const withDeferredDispatcher = <T extends AnyTool>(tool: T): T => {
  deferredDispatchers.add(tool)
  return tool
}

export const withAvailability = <T extends AnyTool>(tool: T, available: Effect.Effect<Availability>): T => {
  availabilityOf.set(tool, available)
  return tool
}

const registryLayer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const applications = yield* ApplicationTools.Service
    const external = yield* ExternalToolSource.Service
    const resources = yield* ToolOutputStore.Service
    const policies = yield* ToolPolicyGate.Service
    const nudges = yield* NudgeService.Service
    type Registration = { readonly identity: object; readonly tool: AnyTool }
    const local = new Map<string, Array<{ readonly token: object; readonly registration: Registration }>>()

    const settleRaw = Effect.fn("ToolRegistry.settleRaw")(function* (
      input: ExecuteInput,
      advertised: object,
      deferredTools: ReadonlyArray<ToolCatalogue.Source>,
      invokeDeferred?: ToolContext["invokeDeferred"],
      halt?: { halted: boolean },
    ) {
      const registration =
        local.get(input.call.name)?.at(-1)?.registration ??
        applications.entries().get(input.call.name) ??
        (yield* external.entries()).get(input.call.name)
      if (!registration || registration.identity !== advertised)
        return yield* new ToolFailure({ message: `Stale tool call: ${input.call.name}` })
      const startedAt = Date.now()
      let launchTimer: ReturnType<typeof setTimeout> | undefined
      let launched = false
      const commandLaunch = {
        succeeded: () => {
          launched = true
          if (launchTimer !== undefined) clearTimeout(launchTimer)
        },
      }
      const launchGuard = Effect.callback<never, ToolFailure>((resume) => {
        if (!launched)
          launchTimer = setTimeout(
            () =>
              resume(
                Effect.fail(
                  new ToolFailure({
                    message:
                      `Command did not launch within ${ToolDeadline.COMMAND_LAUNCH_TIMEOUT_MS / 1_000}s. ` +
                      `Nothing was confirmed running; control has returned to you. Preflight, policy, job registration, or OS process creation stalled. Inspect the command before retrying it.`,
                  }),
                ),
              ),
            ToolDeadline.COMMAND_LAUNCH_TIMEOUT_MS,
          )
        return Effect.sync(() => {
          if (launchTimer !== undefined) clearTimeout(launchTimer)
        })
      })
      const run = Effect.gen(function* () {
        if (input.call.name !== "nudge") {
          const blocked = yield* nudges.beforeTool({
            sessionID: input.sessionID,
            agentID: String(input.agent),
            callID: input.call.id,
            name: input.call.name,
            arguments: input.call.input,
            directory: input.directory,
          })
          if (blocked) return yield* new ToolFailure({ message: blocked })
        }
        const screened = yield* policies.screen({
          sessionID: input.sessionID,
          agent: input.agent,
          tool: input.call.name,
          toolCallID: input.call.id,
          input: input.call.input,
        })
        if (screened.kind === "refuse") {
          if (screened.halt && halt) halt.halted = true
          return yield* new ToolFailure({ message: screened.message })
        }
        const rewrittenExcess = ToolDeadline.exceedsLimit(input.call.name, screened.input, screened.maxToolTimeoutMs)
        if (rewrittenExcess && input.call.name !== "bash")
          return yield* new ToolFailure({ message: ToolDeadline.refusal(input.call.name, rewrittenExcess) })
        const executionInput = rewrittenExcess
          ? { ...(screened.input as Record<string, unknown>), timeout: rewrittenExcess.timeoutMs }
          : screened.input
        const deadline = ToolDeadline.resolve(input.call.name, executionInput, screened.maxToolTimeoutMs)
        const expiresAt = startedAt + deadline.timeoutMs
        const remainingMs = Math.max(0, expiresAt - Date.now())
        const executionRemainingMs =
          input.call.name === "bash" ? remainingMs + ToolDeadline.COMMAND_LAUNCH_TIMEOUT_MS : remainingMs
        const execution = settle(
          registration.tool,
          executionInput === input.call.input ? input.call : { ...input.call, input: executionInput },
          {
            sessionID: input.sessionID,
            agent: input.agent,
            assistantMessageID: input.assistantMessageID,
            toolCallID: input.call.id,
            deadline: {
              startedAt,
              expiresAt,
              timeoutMs: deadline.timeoutMs,
              limitMs: deadline.limitMs,
            },
            ...(input.call.name === "bash" ? { commandLaunch } : {}),
            ...(input.model === undefined ? {} : { model: input.model }),
            ...(input.timing === undefined ? {} : { timing: input.timing }),
            attachmentPaths: input.attachmentPaths ?? new Set(),
            ...(input.imageBudget === undefined ? {} : { imageBudget: input.imageBudget }),
            ...(deferredTools.length === 0 ? {} : { deferredTools }),
            ...(invokeDeferred === undefined || !deferredDispatchers.has(registration.tool) ? {} : { invokeDeferred }),
          },
        ).pipe(
          Effect.timeoutOrElse({
            duration: executionRemainingMs,
            orElse: () =>
              Effect.fail(new ToolFailure({ message: ToolDeadline.expired(input.call.name, deadline.timeoutMs) })),
          }),
        )
        const output = yield* execution
        const note = [
          screened.note,
          rewrittenExcess
            ? `The requested soft wait was reduced from ${rewrittenExcess.requestedMs} ms to this officer's ${rewrittenExcess.limitMs} ms limit. The command can continue as a supervised job after the wait.`
            : undefined,
        ]
          .filter((value) => value !== undefined)
          .join("\n")
        return {
          output: note ? withPolicyNote(output, note) : output,
          tool: registration.tool,
        }
      })
      const guarded = input.call.name === "bash" ? run.pipe(Effect.raceFirst(launchGuard)) : run
      return yield* guarded
    })

    const settleWith = Effect.fn("ToolRegistry.settle")(function* (
      input: ExecuteInput,
      advertised: object,
      deferredTools: ReadonlyArray<ToolCatalogue.Source>,
      invokeDeferred?: ToolContext["invokeDeferred"],
      halt?: { halted: boolean },
    ) {
      const pending = yield* settleRaw(input, advertised, deferredTools, invokeDeferred, halt).pipe(
        Effect.catchTag("LLM.ToolFailure", (failure) =>
          Effect.succeed({ result: { type: "error" as const, value: failure.message } }),
        ),
      )
      if ("result" in pending) return halt?.halted === true ? { ...pending, halted: true as const } : pending
      const output = pending.output
      const bounded = yield* resources.bound({
        sessionID: input.sessionID,
        toolCallID: input.call.id,
        output,
        preview: outputPreview(pending.tool),
      })
      const retainedArtifacts = bounded.artifacts ?? []
      const semanticArtifacts =
        retainedArtifacts.length > 0 && retainedArtifacts.every((artifact) => artifact.semanticSummary === "eligible")
          ? retainedArtifacts
          : []
      const semanticSummarySource =
        semanticArtifacts.length === 0 ? {} : { semanticSummarySource: { output, artifacts: semanticArtifacts } }
      const result = ToolOutput.toResultValue(bounded.output)
      const halted = halt?.halted === true ? ({ halted: true } as const) : {}
      if (result.type === "error")
        return bounded.outputPaths.length > 0
          ? { result, outputPaths: bounded.outputPaths, ...semanticSummarySource, ...halted }
          : { result, ...halted }
      return bounded.outputPaths.length > 0
        ? { result, output: bounded.output, outputPaths: bounded.outputPaths, ...semanticSummarySource, ...halted }
        : { result, output: bounded.output, ...halted }
    })

    return Service.of({
      register: Effect.fn("ToolRegistry.register")(function* (tools) {
        const entries = Object.entries(tools)
        if (entries.length === 0) return
        yield* Effect.forEach(entries, ([name, tool]) => validateRegistration(name, tool), { discard: true })
        yield* Effect.uninterruptible(
          Effect.gen(function* () {
            const token = {}
            for (const [name, tool] of entries)
              local.set(name, [...(local.get(name) ?? []), { token, registration: { identity: {}, tool } }])
            yield* Effect.addFinalizer(() =>
              Effect.sync(() => {
                for (const [name] of entries) {
                  const registrations = local.get(name)?.filter((registration) => registration.token !== token) ?? []
                  if (registrations.length > 0) local.set(name, registrations)
                  else local.delete(name)
                }
              }),
            )
          }),
        )
      }),
      catalogue: Effect.fn("ToolRegistry.catalogue")(function* () {
        const sources = new Map<string, ToolCatalogue.Source>()
        for (const [name, registration] of yield* external.entries())
          sources.set(name, {
            server: ToolCatalogue.externalServer(name),
            definition: definition(name, registration.tool),
          })
        for (const [name, registration] of applications.entries())
          sources.set(name, { server: "application", definition: definition(name, registration.tool) })
        for (const [name, entries] of local) {
          const registration = entries.at(-1)?.registration
          if (registration) sources.set(name, { server: "core", definition: definition(name, registration.tool) })
        }
        return [...sources.values()].toSorted((a, b) => a.definition.name.localeCompare(b.definition.name))
      }),
      materialize: Effect.fn("ToolRegistry.materialize")(function* (
        offered: (name: string) => boolean = () => true,
        discovered = new Set<string>(),
        variantOf = () => undefined,
        nativeBudgetTokens?: number,
        redirect: Redirect = () => undefined,
      ) {
        type MaterializedRegistration = Registration & { readonly server: string; readonly deferred: boolean }
        const registrations = new Map<string, MaterializedRegistration>()
        for (const [name, entry] of yield* external.entries())
          registrations.set(name, { ...entry, server: ToolCatalogue.externalServer(name), deferred: true })
        for (const [name, entry] of applications.entries())
          registrations.set(name, { ...entry, server: "application", deferred: false })
        for (const [name, entries] of local) {
          const registration = entries.at(-1)?.registration
          if (registration)
            registrations.set(name, { ...registration, server: "core", deferred: isDeferred(registration.tool) })
        }
        const unavailable = new Map<string, string>()
        for (const [name, registration] of registrations) {
          if (!offered(name)) {
            registrations.delete(name)
            continue
          }
          const available = availabilityOf.get(registration.tool)
          if (available === undefined) continue
          const reason = whyUnavailable(yield* available)
          if (reason === undefined) continue
          registrations.delete(name)
          unavailable.set(name, reason)
        }
        const unavailableNames = [...unavailable.keys()]
        const unavailableReasonFor = (name: string) => {
          const resolved = resolveToolName(name, unavailableNames)
          return resolved === undefined ? undefined : unavailableToolMessage(resolved, unavailable.get(resolved)!)
        }
        const nativeNames = new Set(
          nativeDefinitions(
            [...registrations]
              .filter(([, registration]) => !registration.deferred)
              .map(([name, registration]) => definition(name, registration.tool, variantOf(name))),
            nativeBudgetTokens,
          ).map((tool) => tool.name),
        )
        for (const [name, registration] of registrations)
          if (!nativeNames.has(name) && !registration.deferred)
            registrations.set(name, { ...registration, deferred: true })
        const resident = new Map([...registrations].filter(([, registration]) => !registration.deferred))
        const deferred = [...registrations]
          .filter(([, registration]) => registration.deferred)
          .map(([name, registration]) => ({
            server: registration.server,
            definition: definition(name, registration.tool, variantOf(name)),
          }))
          .toSorted((a, b) => a.definition.name.localeCompare(b.definition.name))
        const deferredByName = new Map(
          deferred.map((source) => [source.definition.name, registrations.get(source.definition.name)!]),
        )
        const callableNames = [...resident.keys(), ...deferredByName.keys()]
        const repeated = repeatGuard()
        const residentNames = [...resident.keys()]
        const deferredNames = [...deferredByName.keys()]
        return {
          definitions: Array.from(resident, ([name, registration]) =>
            definition(name, registration.tool, variantOf(name)),
          ),
          sideEffects: Object.fromEntries(
            [...resident, ...deferredByName].map(([name, registration]) => [name, sideEffect(registration.tool)]),
          ),
          deferred,
          settle: (input) => repeated(input.call, () => settleOnce(input)),
        }
        function settleOnce(input: ExecuteInput): Effect.Effect<Settlement, ToolOutputStore.Error> {
            const registration = resident.get(input.call.name) ?? deferredByName.get(input.call.name)
            const halt = { halted: false }
            const invokeDeferred: NonNullable<ToolContext["invokeDeferred"]> = (name, targetInput) => {
              const callDirectly = (native: string) =>
                Effect.fail(
                  new ToolFailure({
                    message:
                      `${native} is a resident provider-native tool already advertised in this turn. ` +
                      `Call ${native} directly as the tool name; do not use tool_call or tool_search for resident tools.`,
                  }),
                )
              if (resident.has(name)) return callDirectly(name)
              const resolved = resolveToolName(name, deferredNames)
              const target = resolved === undefined ? undefined : deferredByName.get(resolved)
              if (target !== undefined && resolved !== undefined) {
                return settleRaw(
                  { ...input, call: { type: "tool-call", id: input.call.id, name: resolved, input: targetInput } },
                  target.identity,
                  deferred,
                  undefined,
                  halt,
                ).pipe(Effect.map((settled) => settled.output))
              }
              const nearResident = resolveToolName(name, residentNames)
              if (nearResident !== undefined) return callDirectly(nearResident)
              const switchedOff = unavailableReasonFor(name)
              if (switchedOff !== undefined) return Effect.fail(new ToolFailure({ message: switchedOff }))
              const hint = ToolRuntime.closestToolName(name, deferredNames)
              const available =
                deferredNames.length === 0
                  ? "This instance has no deferred tool to reach through tool_call."
                  : `Callable through tool_call here: ${boundedNameList(deferredNames)}.`
              return Effect.fail(
                new ToolFailure({
                  message:
                    `No deferred tool called ${name} is installed on this instance. Nothing ran. ` +
                    (hint === undefined ? "" : `Did you mean "${hint}"? `) +
                    `${available} Call tool_search for any other capability and use an exact name it returns.`,
                }),
              )
            }
            if (registration) return settleWith(input, registration.identity, deferred, invokeDeferred, halt)
            if (deferredByName.has(input.call.name))
              return Effect.succeed({
                result: {
                  type: "error",
                  value:
                    `Tool ${input.call.name} is listed as installed but has no registration behind it, ` +
                    `which is a fault in this instance's tool wiring rather than a capability you lack. ` +
                    `Nothing ran. Available tools: ${boundedNameList(callableNames)}.`,
                },
              })
            const redirected = redirect(input.call.name, input.call.input)
            if (redirected !== undefined)
              return redirected.pipe(
                Effect.map((answer) => ({ result: { type: answer.ran ? ("text" as const) : ("error" as const), value: answer.text } })),
              )
            return Effect.succeed({
              result: {
                type: "error",
                value:
                  unavailableReasonFor(input.call.name) ??
                  ToolRuntime.unknownToolMessage(input.call.name, callableNames),
              },
            })
        }
      }),
    })
  }),
)

export const layer = Layer.effect(
  Tools.Service,
  Service.use((registry) => Effect.succeed(Tools.Service.of({ register: registry.register }))),
).pipe(Layer.provideMerge(registryLayer))

function withPolicyNote(output: ToolOutput, note: string): ToolOutput {
  const text = { type: "text" as const, text: note }
  if (output.content.length === 0)
    return {
      structured: output.structured,
      content: [text, { type: "text" as const, text: stringifyStructured(output.structured) }],
    }
  return { structured: output.structured, content: [text, ...output.content] }
}

function stringifyStructured(value: unknown) {
  if (typeof value === "string") return value
  try {
    return JSON.stringify(value) ?? String(value)
  } catch {
    return String(value)
  }
}

export const defaultLayer = layer.pipe(
  Layer.provide(ApplicationTools.layer),
  Layer.provide(ExternalToolSource.layer),
  Layer.provide(ToolOutputStore.defaultLayer),
  Layer.provide(NudgeService.defaultLayer),
)

export const node = makeLocationNode({
  service: Service,
  layer,
  deps: [ApplicationTools.node, ExternalToolSource.node, ToolOutputStore.node, ToolPolicyGate.node, NudgeService.node],
})

export const toolsNode = makeLocationNode({
  service: Tools.Service,
  layer,
  deps: [ApplicationTools.node, ExternalToolSource.node, ToolOutputStore.node, ToolPolicyGate.node, NudgeService.node],
})
