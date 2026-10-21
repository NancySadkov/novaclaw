export * as ToolPolicyGate from "./tool-policy-gate"

import { Context, Effect, Layer, Scope } from "effect"
import { Config } from "./config"
import { Database } from "./database/database"
import { makeLocationNode } from "./effect/app-node"
import { Location } from "./location"
import { PermissionV2 } from "./permission"
import type { AgentV2 } from "./agent"
import type { SessionSchema } from "./session/schema"
import { SessionStore } from "./session/store"
import { SessionEffectiveConfig } from "./session/effective-config"
import { ToolPolicy } from "./tool-policy"
import { SessionPolicyDecisionTable } from "./tool-policy.sql"


export interface ScreenInput {
  readonly sessionID: SessionSchema.ID
  readonly agent: AgentV2.ID
  readonly tool: string
  readonly toolCallID: string
  readonly input: unknown
}

export type Screened =
  | {
      readonly kind: "run"
      readonly input: unknown
      readonly note?: string
      readonly maxToolTimeoutMs?: number
    }
  /** Do not run the tool. `message` is model-facing and already explains itself. */
  | { readonly kind: "refuse"; readonly message: string; readonly halt: boolean }

export interface Interface {
  readonly install: (
    providers: readonly ToolPolicy.Provider[],
  ) => Effect.Effect<void, ToolPolicy.RegistrationError, Scope.Scope>
  readonly installed: () => Effect.Effect<readonly string[]>
  readonly list: () => Effect.Effect<readonly Installed[]>
  readonly screen: (input: ScreenInput) => Effect.Effect<Screened>
}

export interface Installed {
  readonly id: string
  readonly describe: string
  readonly alwaysOn: boolean
  readonly safetyCritical: boolean
  readonly enabled: boolean
}

export class Service extends Context.Service<Service, Interface>()("@novaclaw/v2/ToolPolicyGate") {}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const { db } = yield* Database.Service
    const config = yield* Config.Service
    const location = yield* Location.Service
    const permission = yield* PermissionV2.Service
    const sessions = yield* SessionStore.Service
    const effective = yield* SessionEffectiveConfig.Service

    const providers = new Map<string, ToolPolicy.Provider>()

    const install: Interface["install"] = (batch) =>
      Effect.gen(function* () {
        if (batch.length === 0) return
        const seen = new Set(providers.keys())
        for (const provider of batch) {
          yield* ToolPolicy.validateRegistration(provider.id, seen)
          seen.add(provider.id)
        }
        yield* Effect.uninterruptible(
          Effect.gen(function* () {
            for (const provider of batch) providers.set(provider.id, provider)
            yield* Effect.addFinalizer(() =>
              Effect.sync(() => {
                for (const provider of batch) {
                  if (providers.get(provider.id) === provider) providers.delete(provider.id)
                }
              }),
            )
          }),
        )
      })

    const disabledIDs = Effect.fnUntraced(function* () {
      const entries = yield* config.entries()
      return ToolPolicy.disabledPolicies(
        entries.filter((entry) => entry.type === "document").map((entry) => entry.info.tool_policy),
      )
    })

    const list: Interface["list"] = () =>
      Effect.gen(function* () {
        const off = yield* disabledIDs()
        return [...providers.values()]
          .map((provider) => ({
            id: provider.id,
            describe: provider.describe,
            alwaysOn: ToolPolicy.alwaysOn(provider),
            safetyCritical: ToolPolicy.safetyCritical(provider),
            enabled: !off.has(provider.id),
          }))
          .toSorted((a, b) => a.id.localeCompare(b.id))
      })

    const directoryOf = Effect.fnUntraced(function* (sessionID: SessionSchema.ID) {
      const session = yield* sessions.get(sessionID)
      return session?.location.directory ?? location.directory
    })

    const consult = (provider: ToolPolicy.Provider, request: ToolPolicy.Request) =>
      provider.evaluate(request).pipe(
        Effect.timeout(ToolPolicy.PROVIDER_BUDGET),
        Effect.map(
          (outcome): ToolPolicy.Result => ({
            id: provider.id,
            kind: "answered",
            outcome,
            safetyCritical: ToolPolicy.safetyCritical(provider),
          }),
        ),
        Effect.catchTag("TimeoutError", () =>
          Effect.succeed<ToolPolicy.Result>({
            id: provider.id,
            kind: "timed-out",
            safetyCritical: ToolPolicy.safetyCritical(provider),
          }),
        ),
        Effect.catchCause(() =>
          Effect.succeed<ToolPolicy.Result>({
            id: provider.id,
            kind: "errored",
            safetyCritical: ToolPolicy.safetyCritical(provider),
          }),
        ),
      )

    const record = (input: {
      readonly sessionID: SessionSchema.ID
      readonly toolCallID: string
      readonly tool: string
      readonly decision: ToolPolicy.Decision
      readonly as?: ToolPolicy.OutcomeType
      readonly detail?: string
    }) =>
      db
        .insert(SessionPolicyDecisionTable)
        .values({
          id: ToolPolicy.decisionID(input.sessionID, input.toolCallID, input.tool),
          session_id: input.sessionID,
          tool_call_id: input.toolCallID,
          tool: input.tool,
          decision: input.as ?? input.decision.type,
          detail: input.detail ?? input.decision.detail,
          providers: input.decision.providers,
          patched: Object.keys(input.decision.patch).length === 0 ? null : { ...input.decision.patch },
          time_created: Date.now(),
        })
        .onConflictDoUpdate({
          target: SessionPolicyDecisionTable.id,
          set: {
            decision: input.as ?? input.decision.type,
            detail: input.detail ?? input.decision.detail,
            providers: input.decision.providers,
            patched: Object.keys(input.decision.patch).length === 0 ? null : { ...input.decision.patch },
            time_created: Date.now(),
          },
        })
        .run()
        // 🔴 `orDie`, and the ORDER around it is the safety property: the receipt is written BEFORE
        // the tool runs, so a database defect stops the call instead of letting an intervention apply
        // unrecorded. "Bind every intervention to a receipt" is only a promise if the binding is what
        // gates the action rather than something attempted afterwards.
        .pipe(Effect.orDie)

    const screen: Interface["screen"] = Effect.fn("ToolPolicyGate.screen")(function* (input) {
      const maxToolTimeoutMs = (yield* effective.resolve(input.sessionID)).maxToolTimeoutMs
      const directory = yield* directoryOf(input.sessionID)
      const requested: readonly string[] = []

      const candidates = [...providers.values()].filter((provider) => ToolPolicy.alwaysOn(provider))
      if (candidates.length === 0) return { kind: "run", input: input.input, maxToolTimeoutMs } satisfies Screened

      const off = yield* disabledIDs()

      const applicable = candidates.filter((provider) => !off.has(provider.id))
      if (applicable.length === 0) return { kind: "run", input: input.input, maxToolTimeoutMs } satisfies Screened

      const request: ToolPolicy.Request = {
        sessionID: input.sessionID,
        agent: input.agent,
        tool: input.tool,
        toolCallID: input.toolCallID,
        input:
          typeof input.input === "object" && input.input !== null && !Array.isArray(input.input)
            ? (input.input as Record<string, unknown>)
            : {},
        directory,
      }

      const results = yield* Effect.forEach(applicable, (provider) => consult(provider, request), {
        concurrency: "unbounded",
      })
      const decision = ToolPolicy.compose(results)

      if (decision.type === "allow") {
        const unavailable = decision.providers.some(
          (entry) => entry.outcome === "timed-out" || entry.outcome === "errored",
        )
        if (unavailable)
          yield* record({
            sessionID: input.sessionID,
            toolCallID: input.toolCallID,
            tool: input.tool,
            decision,
            detail:
              `The call ran, and not every installed policy answered: ` +
              decision.providers
                .filter((entry) => entry.outcome === "timed-out" || entry.outcome === "errored")
                .map((entry) => `\`${entry.id}\` ${entry.outcome}`)
                .join(", ") +
              `. Those policies are advisory (not safety-critical), so their silence did not refuse the call.`,
          })
        return { kind: "run", input: input.input, maxToolTimeoutMs } satisfies Screened
      }

      if (decision.type === "deny" || decision.type === "halt") {
        yield* record({
          sessionID: input.sessionID,
          toolCallID: input.toolCallID,
          tool: input.tool,
          decision,
        })
        return {
          kind: "refuse",
          halt: decision.type === "halt",
          message: refusalMessage(decision),
        } satisfies Screened
      }

      if (decision.type === "approve") {
        for (const approval of decision.approvals) {
          const failure = yield* permission
            .assert({
              sessionID: input.sessionID,
              action: approval.action,
              resources: [...approval.resources],
              ...(approval.save === undefined ? {} : { save: [...approval.save] }),
              agent: input.agent,
              minimumEffect: "ask",
              metadata: {
                policyID: approval.id,
                policyReason: approval.reason,
                tool: input.tool,
              },
            })
            .pipe(
              Effect.as(undefined as unknown),
              Effect.catch((error) => Effect.succeed(error as unknown)),
            )
          if (failure !== undefined) {
            const refused =
              PermissionV2.denialMessage(failure) ??
              `The approval requested by the policy \`${approval.id}\` was not granted, so nothing ran.`
            yield* record({
              sessionID: input.sessionID,
              toolCallID: input.toolCallID,
              tool: input.tool,
              decision,
              as: "deny",
              detail: `\`${approval.id}\` asked for approval and it was not granted: ${approval.reason}`,
            })
            return { kind: "refuse", halt: false, message: refused } satisfies Screened
          }
        }
      }

      yield* record({
        sessionID: input.sessionID,
        toolCallID: input.toolCallID,
        tool: input.tool,
        decision,
      })
      const patched =
        Object.keys(decision.patch).length === 0 ? input.input : ToolPolicy.applyPatch(request.input, decision.patch)
      return { kind: "run", input: patched, note: decision.detail, maxToolTimeoutMs } satisfies Screened
    })

    return Service.of({
      install,
      installed: () => Effect.sync(() => [...providers.keys()].toSorted()),
      list,
      screen,
    })
  }),
)

export function refusalMessage(decision: ToolPolicy.Decision) {
  const shared =
    `${decision.detail} A pre-action policy is installed by whoever set this NovaClaw up, so no consent ` +
    `prompt and no permission change made from inside this session can widen it, and spelling the call ` +
    `differently will be refused the same way.`
  return decision.type === "halt"
    ? `${shared} This is a HALT, not a single refusal: stop working, and report what you had done and ` +
        `what was refused. Do not call another tool.`
    : `${shared} Continue with what you ARE able to do; if the task genuinely cannot finish without this ` +
        `call, name it in your reply and stop retrying.`
}

export const node = makeLocationNode({
  service: Service,
  layer,
  deps: [
    Config.node,
    Database.node,
    Location.node,
    PermissionV2.node,
    SessionStore.node,
    SessionEffectiveConfig.node,
  ],
})
