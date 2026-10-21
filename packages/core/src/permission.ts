export * as PermissionV2 from "./permission"

import path from "path"
import { makeLocationNode } from "./effect/app-node"
import { Global } from "./global"
import { Context, Effect as EffectRuntime, Layer, Schema } from "effect"
import { Permission } from "@novaclaw/schema/permission"
import { Location } from "./location"
import { AgentV2 } from "./agent"
import { SessionV2 } from "./session"
import { SessionStore } from "./session/store"
import { SessionEffectiveConfig } from "./session/effective-config"
import { Wildcard } from "./util/wildcard"
import {
  ASK_BEFORE_CHANGES_RULES,
  attendedRoot,
  autoResolvedMode,
  chainAutoGrant,
  EFFECTIVE_CONFIG_DEFAULTS,
  HOST_MUTATING_ACTIONS,
  MODE_RULES,
  rootAttendance,
  stanceOf,
  unattendedStanceRules,
  type PermissionMode,
  type RootType,
} from "./session/config-resolve"
import { ConfigPluginGlob } from "./config/plugin/glob"
import { FSUtil } from "./fs-util"
import { SessionAutoGrant } from "./session/auto-grant"
import { ShortChat } from "./session/runner/short-chat"

const REPORT_RESOURCE = path.join(Global.Path.tmp, "*").replaceAll("\\", "/")

export const modeRulesFor = (mode: PermissionMode): Permission.Ruleset =>
  mode === "plan"
    ? [
        ...MODE_RULES[mode],
        { action: "create", resource: REPORT_RESOURCE, effect: "allow" as const },
        { action: "write", resource: REPORT_RESOURCE, effect: "allow" as const },
        { action: "edit", resource: REPORT_RESOURCE, effect: "allow" as const },
        { action: "external_directory_write", resource: REPORT_RESOURCE, effect: "allow" as const },
      ]
    : MODE_RULES[mode]

export interface FeatureSwitches {
  readonly shortChat?: boolean | undefined
  readonly surgicalEdits?: boolean | undefined
  readonly askBeforeChanges?: boolean | undefined
}

export const featureRulesFor = (resolved: FeatureSwitches): Permission.Ruleset => [
  ...ShortChat.permissionRules(resolved.shortChat),
  ...(stanceOf("surgicalEdits", resolved.surgicalEdits)
    ? [{ action: "write", resource: "*", effect: "deny" as const }]
    : []),
  ...(stanceOf("askBeforeChanges", resolved.askBeforeChanges) ? ASK_BEFORE_CHANGES_RULES : []),
]

export const horizonLayers = (input: {
  readonly agent: Permission.Ruleset | undefined
  readonly mode: PermissionMode
  readonly resolved: FeatureSwitches
  readonly rootType: RootType
}): ReadonlyArray<Permission.Ruleset> => [
  input.agent ?? [],
  modeRulesFor(input.mode),
  featureRulesFor(input.resolved),
  unattendedStanceRules(input.rootType, input.mode),
]

export { Effect, Rule, Ruleset } from "@novaclaw/schema/permission"
const missingAgentPermissions: Permission.Ruleset = [{ action: "*", resource: "*", effect: "deny" }]

export const ID = Permission.ID
export type ID = typeof ID.Type

export const Source = Permission.Source
export type Source = typeof Source.Type

const RequestFields = {
  sessionID: Permission.Request.fields.sessionID,
  action: Permission.Request.fields.action,
  resources: Permission.Request.fields.resources,
  save: Permission.Request.fields.save,
  metadata: Permission.Request.fields.metadata,
  source: Permission.Request.fields.source,
}

export const AssertInput = Schema.Struct({
  id: ID.pipe(Schema.optional),
  ...RequestFields,
  agent: AgentV2.ID.pipe(Schema.optional),
  attachmentPaths: Schema.Array(Schema.String).pipe(Schema.optional),
  targets: Schema.Array(Schema.Struct({ resource: Schema.String, canonical: Schema.String })).pipe(Schema.optional),
  minimumEffect: Permission.Effect.pipe(Schema.optional),
  denyAliases: Schema.Array(Schema.String).pipe(Schema.optional),
}).annotate({ identifier: "PermissionV2.AssertInput" })
export type AssertInput = typeof AssertInput.Type

export const AskResult = Schema.Struct({
  id: ID,
  effect: Permission.Effect,
}).annotate({ identifier: "PermissionV2.AskResult" })
export type AskResult = typeof AskResult.Type

export const DenialReason = Schema.Literals([
  "unattended-confined",
  "attachment-protected",
  "chain-unreadable",
  "unattended-unanswerable",
  "unanswerable-chain-unreadable",
  "ask-removed",
  "plugin-door",
])
export type DenialReason = typeof DenialReason.Type

export class DeniedError extends Schema.TaggedErrorClass<DeniedError>()("PermissionV2.DeniedError", {
  rules: Permission.Ruleset,
  reason: DenialReason.pipe(Schema.optional),
}) {}

export type Error = DeniedError

export const GRANT_IN_ADVANCE = {
  keys: ["permissions", "agents"] as const,
  sentence:
    `Widening this is the operator's decision and it is made IN ADVANCE, as a standing rule in the ` +
    `instance's permission settings (the \`permissions\` config key, or \`agents\` for one ` +
    `colleague's own ruleset). Nothing can be granted mid-run: this instance never interrupts anyone ` +
    `to ask, so there is no prompt to answer and no reply that would help.`,
} as const

export function denialMessage(error: unknown): string | undefined {
  if (error instanceof DeniedError) {
    const denied = error.rules.filter((rule) => rule.effect === "deny")
    const rules = denied.length ? denied : error.rules
    const actions = [...new Set(rules.map((rule) => rule.action))].join(", ") || "unknown"
    const resources = [...new Set(rules.map((rule) => rule.resource))].join(", ") || "unknown"
    if (error.reason === "unattended-confined")
      return (
        `Permission denied: this is an UNATTENDED session, confined to its own working folder. ` +
        `Creating or modifying anything outside that folder is refused outright (action '${actions}') — ` +
        `no user is present to approve an exception, so waiting or retrying will change nothing. ` +
        `Do the work inside this session's folder instead: relative paths resolve there, and you may create ` +
        `whatever files and subfolders you need. If something outside is genuinely required, finish what you ` +
        `can and name the blocked path in your result.`
      )
    if (error.reason === "chain-unreadable")
      return (
        `Permission denied: this session's parent chain could not be read, so there is no way to tell whether ` +
        `anyone is present to approve an exception (action '${actions}'). An attendance question this instance ` +
        `cannot answer is not a licence to act outside the working folder, so the request is refused rather ` +
        `than granted on a guess — what is broken is the session records, not your request, and no user reply ` +
        `can unblock it. Do the work inside this session's folder instead: relative paths resolve there, and ` +
        `you may create whatever files and subfolders you need. If something outside is genuinely required, ` +
        `finish what you can and name the blocked path in your result.`
      )
    if (error.reason === "attachment-protected")
      return (
        `Permission denied: '${resources}' was ATTACHED to this conversation by the user, so it is one of ` +
        `their own source files rather than working material. This is an UNATTENDED session, so no one is ` +
        `present to approve modifying it and waiting or retrying will change nothing. Write your output to a ` +
        `NEW file instead and name the attached file in your result if it genuinely needs to change.`
      )
    if (error.reason === "plugin-door")
      return (
        `Permission denied: '${resources}' is inside this instance's EXTERNAL PLUGIN directory, and no ` +
        `agent may write there — including this one, in any permission mode. Anything in that folder is ` +
        `imported and RUN at NovaClaw's next start, at the user's own privilege, before any permission ` +
        `check happens, so writing it would be choosing what this program executes rather than editing a ` +
        `file. This refusal is structural: no setting, mode or permission rule can lift it, and retrying, ` +
        `renaming or reaching the same folder another way will not either. If a plugin is genuinely what ` +
        `the task needs, write the file somewhere you ARE allowed to — your own project folder — and say ` +
        `in your reply where it is and what it does, so the user can install it themselves.`
      )
    if (error.reason === "unattended-unanswerable")
      return (
        `Permission denied: action '${actions}' on '${resources}' is not granted by any standing rule, and ` +
        `this is an UNATTENDED session — no operator is present to grant it. Asking would stall the whole ` +
        `run instead of gating it, so the request is refused immediately. Waiting, retrying, or trying to ` +
        `get the permission widened mid-run will change nothing. ` +
        `Continue with the tools you ARE allowed to use and finish what you can. ${GRANT_IN_ADVANCE.sentence} ` +
        `So if the task genuinely cannot finish without it, name '${actions}' in your result and stop trying it.`
      )
    if (error.reason === "ask-removed")
      return (
        `Permission denied: action '${actions}' on '${resources}' is outside what this session may touch, ` +
        `and no standing rule grants it. This instance does not interrupt anyone to ask — the refusal ` +
        `arrives immediately so you can adapt instead of waiting, and retrying will not change it. ` +
        `If you need somewhere for notes, a plan, a draft or any other scratch work, use YOUR OWN ` +
        `PROJECT FOLDER — that is what it is for, and writing there needs no permission. ` +
        `If the task genuinely cannot be done inside it, say so in your result and name '${actions}' ` +
        `rather than trying again. ${GRANT_IN_ADVANCE.sentence}`
      )
    if (error.reason === "unanswerable-chain-unreadable")
      return (
        `Permission denied: action '${actions}' on '${resources}' is not granted by any standing rule, and ` +
        `this session's parent chain could not be read — so there is no way to tell whether an operator is ` +
        `reachable. An attendance question this instance cannot answer is not a licence to act, and a request ` +
        `nobody may be there to grant would stall the run rather than gate it, so the request is refused ` +
        `rather than granted on a guess. What is broken is the session records, not your request, and no user ` +
        `reply can unblock it. Continue with the tools you ARE allowed to use and finish what you can; if the ` +
        `task genuinely cannot finish without '${actions}', name it in your result and stop trying it.`
      )
    return `Permission denied by policy: action '${actions}' on '${resources}' is not allowed in this mode. Do not retry the same call — work within permitted paths and actions, or ask the user to adjust permissions.`
  }
  return undefined
}

const MUTATING_ACTIONS = new Set(["edit", "write", "trash"])

export type MutationTarget = { readonly resource: string; readonly canonical: string }

export function protectedAttachment(
  action: string,
  targets: readonly MutationTarget[],
  attachmentPaths: readonly string[],
): MutationTarget | undefined {
  if (!MUTATING_ACTIONS.has(action)) return undefined
  const attachments = new Set(attachmentPaths)
  return targets.find((target) => attachments.has(target.canonical))
}


export function pluginDoorDirectories(pattern: string): readonly string[] {
  const head = pattern.split("/")[0] ?? ""
  const braced = /^\{(.+)\}$/.exec(head)
  const names = (braced ? braced[1]!.split(",") : [head]).map((name) => name.trim()).filter((name) => name.length > 0)
  if (names.length === 0 || names.some((name) => /[*?{}[\]]/.test(name)))
    throw new Error(
      `The external-plugin glob no longer begins with a literal directory segment (${pattern}); ` +
        `PermissionV2's plugin-door guard cannot derive what to protect.`,
    )
  return names
}

export const pluginDoors = (configDir: string): readonly string[] =>
  pluginDoorDirectories(ConfigPluginGlob.PATTERN).map((name) => path.join(configDir, name))

const PLUGIN_DOOR_UNSCREENED_ACTIONS: ReadonlySet<string> = new Set(["bash"])

export const PLUGIN_DOOR_ACTIONS: ReadonlySet<string> = new Set(
  HOST_MUTATING_ACTIONS.filter((action) => !PLUGIN_DOOR_UNSCREENED_ACTIONS.has(action)),
)

export function pluginDoorTarget(
  input: {
    readonly action: string
    readonly resources: readonly string[]
    readonly targets?: readonly MutationTarget[]
    readonly denyAliases?: readonly string[]
  },
  doors: readonly string[],
): string | undefined {
  if (!PLUGIN_DOOR_ACTIONS.has(input.action)) return undefined
  const candidates = [
    ...(input.targets ?? []).map((target) => target.canonical),
    ...[...input.resources, ...(input.denyAliases ?? [])].filter((resource) => path.isAbsolute(resource)),
  ]
  return candidates.find((candidate) => doors.some((door) => FSUtil.containsCanonical(door, candidate)))
}

export const AMBIENT_SAFE_BASELINE: Permission.Ruleset = [
  { action: "read", resource: "*", effect: "allow" },
  { action: "explore", resource: "*", effect: "allow" },
  { action: "todowrite", resource: "*", effect: "allow" },
  { action: "resource_status", resource: "*", effect: "allow" },
  { action: "webfetch", resource: "*", effect: "allow" },
  { action: "js", resource: "*", effect: "allow" },
  { action: "websearch", resource: "*", effect: "allow" },
]

export const catchAllAllowRules = (ruleset: Permission.Ruleset): Permission.Ruleset =>
  ruleset.filter((rule) => rule.action === "*" && rule.resource === "*" && rule.effect === "allow")

export function evaluate(action: string, resource: string, ...rulesets: Permission.Ruleset[]): Permission.Rule {
  return (
    rulesets
      .flat()
      .findLast((rule) => Wildcard.match(action, rule.action) && Wildcard.match(resource, rule.resource)) ?? {
      action,
      resource: "*",
      effect: "ask",
    }
  )
}

export function merge(...rulesets: Permission.Ruleset[]): Permission.Ruleset {
  return rulesets.flat()
}

const RESTRICTIVENESS: Readonly<Record<Permission.Effect, number>> = { allow: 0, ask: 1, deny: 2 }

export function matchRule(action: string, resource: string, ruleset: Permission.Ruleset): Permission.Rule | undefined {
  return ruleset.findLast((rule) => Wildcard.match(action, rule.action) && Wildcard.match(resource, rule.resource))
}

export function evaluateNarrowed(
  action: string,
  resource: string,
  base: Permission.Ruleset[],
  constraints: Permission.Ruleset[],
): Permission.Rule {
  let winner = evaluate(action, resource, ...base)
  for (const constraint of constraints) {
    const rule = matchRule(action, resource, constraint)
    if (!rule) continue
    if (RESTRICTIVENESS[rule.effect] > RESTRICTIVENESS[winner.effect]) winner = rule
  }
  return winner
}

export interface Interface {
  readonly ask: (input: AssertInput) => EffectRuntime.Effect<AskResult, SessionV2.NotFoundError>
  readonly assert: (input: AssertInput) => EffectRuntime.Effect<void, Error | SessionV2.NotFoundError>
}

export class Service extends Context.Service<Service, Interface>()("@novaclaw/v2/Permission") {}

export const layer = Layer.effect(
  Service,
  EffectRuntime.gen(function* () {
    const pluginDoorDirs = pluginDoors((yield* Global.Service).config)
    const agents = yield* AgentV2.Service
    const sessions = yield* SessionStore.Service
    const effective = yield* SessionEffectiveConfig.Service

    const autoGrants = yield* SessionAutoGrant.Service

    const configured = EffectRuntime.fn("PermissionV2.configured")(function* (
      sessionID: SessionV2.ID,
      agentID?: AgentV2.ID,
    ) {
      const session = yield* sessions.get(sessionID)
      if (!session) return yield* new SessionV2.NotFoundError({ sessionID })
      const agent = yield* agents.resolve(agentID ?? session.agent)
      if (agent?.paused === true) return missingAgentPermissions
      return agent?.permissions ?? missingAgentPermissions
    })

    function denied(input: AssertInput, rules: Permission.Ruleset) {
      return [...input.resources, ...(input.denyAliases ?? [])].some(
        (resource) => evaluate(input.action, resource, rules).effect === "deny",
      )
    }

    function relevant(input: AssertInput, rules: Permission.Ruleset) {
      return rules.filter((rule) => Wildcard.match(input.action, rule.action))
    }

    const sessionConfig = (sessionID: SessionV2.ID) => effective.resolve(sessionID)

    const evaluateInput = EffectRuntime.fnUntraced(function* (input: AssertInput) {
      const pluginDoorHit = pluginDoorTarget(input, pluginDoorDirs)
      if (pluginDoorHit !== undefined)
        return {
          effect: "deny" as const,
          rules: [{ action: input.action, resource: pluginDoorHit, effect: "deny" as const }],
          reason: "plugin-door" as DenialReason | undefined,
        }

      if (AgentV2.hasFullAuthority(input.agent))
        return {
          effect: "allow" as const,
          rules: [] as Permission.Ruleset,
          reason: undefined as DenialReason | undefined,
          attachment: undefined,
        }
      const resolved = yield* sessionConfig(input.sessionID).pipe(
        EffectRuntime.catch(() => EffectRuntime.succeed(EFFECTIVE_CONFIG_DEFAULTS)),
      )
      const rootType = yield* rootAttendance(input.sessionID, (id) => sessions.get(id as SessionV2.ID)).pipe(
        EffectRuntime.catch(() => EffectRuntime.succeed("unknown" as const)),
      )
      const chainGrant = (yield* autoGrants.any())
        ? yield* chainAutoGrant(input.sessionID, (id) => sessions.get(id as SessionV2.ID), autoGrants.mode)
        : undefined
      const mode: PermissionMode = autoResolvedMode({
        resolvedMode: resolved.permissionMode,
        rootType,
        grant: chainGrant,
      })
      const configuredRules = yield* configured(input.sessionID, input.agent)
      const stance = unattendedStanceRules(rootType, mode)
      const namedWorkspaces: Permission.Ruleset = configuredRules.filter(
        (rule) => rule.action === "external_directory_write" && rule.effect === "allow" && rule.resource !== "*",
      )
      const named = (resource: string) =>
        matchRule("external_directory_write", resource, namedWorkspaces)?.effect === "allow"
      const modeRules = modeRulesFor(mode)
      const featureRules = featureRulesFor(resolved)
      const readBaseline: Permission.Ruleset = [{ action: "external_directory_read", resource: "*", effect: "allow" }]
      const rules = [
        ...readBaseline,
        ...configuredRules,
        ...modeRules,
        ...featureRules,
        ...stance,
        ...namedWorkspaces,
      ]
      const confined = [...input.resources, ...(input.denyAliases ?? [])].some(
        (resource) => evaluate(input.action, resource, stance).effect === "deny" && !named(resource),
      )
      if (confined)
        return {
          effect: "deny" as const,
          rules,
          reason: (rootType === "unknown" ? "chain-unreadable" : "unattended-confined") as DenialReason | undefined,
        }
      if (denied(input, configuredRules) || denied(input, modeRules) || denied(input, featureRules))
        return { effect: "deny" as const, rules, reason: undefined as DenialReason | undefined }
      const attachment = protectedAttachment(input.action, input.targets ?? [], input.attachmentPaths ?? [])
      const protecting = attachment !== undefined && mode !== "yolo"
      if (protecting && !attendedRoot(rootType))
        return {
          effect: "deny" as const,
          rules,
          reason: "attachment-protected" as DenialReason | undefined,
          attachment,
        }
      const attachmentRules: Permission.Ruleset = protecting
        ? [{ action: input.action, resource: attachment.resource, effect: "ask" }]
        : []
      const all = [...rules, ...attachmentRules]
      const projectRules: readonly Permission.Rule[] = []
      const effects = input.resources.map(
        (resource) => evaluateNarrowed(input.action, resource, [all], [projectRules]).effect,
      )
      const aliasDenied = (input.denyAliases ?? []).some(
        (resource) => evaluateNarrowed(input.action, resource, [all], [projectRules]).effect === "deny",
      )
      const evaluated: Permission.Effect = effects.includes("deny") ? "deny" : effects.includes("ask") ? "ask" : "allow"
      const effect: Permission.Effect =
        aliasDenied || evaluated === "deny" || input.minimumEffect === "deny"
          ? "deny"
          : evaluated === "ask" || input.minimumEffect === "ask"
            ? "ask"
            : "allow"
      if (effect === "ask")
        return {
          effect: "deny" as const,
          rules: [
            ...all,
            ...input.resources.map((resource) => ({ action: input.action, resource, effect: "deny" as const })),
          ],
          reason: (attendedRoot(rootType)
            ? "ask-removed"
            : rootType === "unknown"
              ? "unanswerable-chain-unreadable"
              : "unattended-unanswerable") as DenialReason | undefined,
        }
      return {
        effect,
        rules: all,
        reason: undefined as DenialReason | undefined,
        attachment: protecting ? attachment : undefined,
      }
    })

    const ask = EffectRuntime.fn("PermissionV2.ask")(function* (input: AssertInput) {
      const result = yield* evaluateInput(input)
      return { id: input.id ?? ID.create(), effect: result.effect }
    })

    const assert = EffectRuntime.fn("PermissionV2.assert")(function* (input: AssertInput) {
      const result = yield* evaluateInput(input)
      if (result.effect !== "deny") return
      return yield* new DeniedError({
        rules: relevant(input, result.rules),
        ...(result.reason ? { reason: result.reason } : {}),
      })
    })

    return Service.of({ ask, assert })
  }),
)

export const locationLayer = layer.pipe(Layer.provideMerge(AgentV2.locationLayer), Layer.provide(Global.layer))

export const node = makeLocationNode({
  service: Service,
  layer,
  deps: [
    Location.node,
    Global.node,
    AgentV2.node,
    SessionStore.node,
    SessionAutoGrant.node,
    SessionEffectiveConfig.node,
  ],
})
