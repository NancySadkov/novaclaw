export * as Access from "./access"

import path from "path"
import { Context, Effect, Layer, Schema } from "effect"
import { makeLocationNode } from "./effect/app-node"
import { Global } from "./global"
import { Location } from "./location"
import { AgentV2 } from "./agent"
import { SessionV2 } from "./session"
import { SessionStore } from "./session/store"
import { Scratch } from "./scratch"
import { FSUtil } from "./fs-util"
import { ConfigPluginGlob } from "./config/plugin/glob"
import { AccessRequest } from "./access-request"

export const Need = AccessRequest.Need
export type Need = AccessRequest.Need
export const Reason = AccessRequest.Reason
export type Reason = AccessRequest.Reason
export const Request = AccessRequest.Request
export type Request = AccessRequest.Request

export class DeniedError extends Schema.TaggedErrorClass<DeniedError>()(
  "Access.DeniedError",
  AccessRequest.Denial.fields,
) {}

export const SETTING_HINT = "Full access is switched on per officer in Settings → Work."

export function denialMessage(error: unknown): string | undefined {
  if (!(error instanceof DeniedError)) return undefined
  const subjects = error.subjects.join(", ")
  if (error.reason === "plugin-door")
    return (
      `Not allowed: ${subjects} is inside this instance's plugin folder. Anything there runs at the next start ` +
      `with the owner's privileges, so no agent may write there, with or without full access. If a plugin is what ` +
      `the task needs, write it in your project folder and tell the operator where it is so they can install it.`
    )
  if (error.reason === "unchecked")
    return `Not done: the access check for ${subjects} could not be completed just now, so nothing ran. Try again.`
  if (error.reason === "full-access-required")
    return (
      `Not allowed: ${subjects} changes how this instance is run, which only an officer with full access may do. ` +
      `Ask your superior to do it, or ask the operator to grant you full access. ${SETTING_HINT}`
    )
  return (
    `Not allowed: ${subjects} is outside the folders you may ${error.need === "read" ? "read" : "change"}. ` +
    `You work inside ${error.folders.join(" and ")}. Retrying will not change this. Do the work there, or ask the ` +
    `operator to grant you full access if the task truly needs more. ${SETTING_HINT}`
  )
}

export const pluginDoorDirectories = (pattern: string): readonly string[] => {
  const head = pattern.split("/")[0] ?? ""
  const braced = /^\{(.+)\}$/.exec(head)
  const names = (braced ? braced[1]!.split(",") : [head]).map((name) => name.trim()).filter((name) => name.length > 0)
  if (names.length === 0 || names.some((name) => /[*?{}[\]]/.test(name)))
    throw new Error(
      `The external-plugin glob no longer begins with a literal directory segment (${pattern}); ` +
        `Access cannot derive which folder to protect.`,
    )
  return names
}

export const pluginDoors = (configDir: string): readonly string[] =>
  pluginDoorDirectories(ConfigPluginGlob.PATTERN).map((name) => path.join(configDir, name))

export const harnessScratch = (): readonly string[] => [Global.Path.tmp, path.join(Global.Path.data, "tool-output")]

export const Folders = AccessRequest.Folders
export type Folders = AccessRequest.Folders

export interface Interface {
  readonly check: (request: Request) => Effect.Effect<void, DeniedError | SessionV2.NotFoundError>
  readonly fullAccess: (sessionID: SessionV2.ID, agent?: AgentV2.ID) => Effect.Effect<boolean, SessionV2.NotFoundError>
  readonly folders: (sessionID: SessionV2.ID, agent?: AgentV2.ID) => Effect.Effect<Folders, SessionV2.NotFoundError>
}

export class Service extends Context.Service<Service, Interface>()("@novaclaw/v2/Access") {}

const inside = (roots: readonly string[], subject: string) =>
  roots.some((root) => FSUtil.containsCanonical(root, subject))

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const doors = pluginDoors((yield* Global.Service).config)
    const agents = yield* AgentV2.Service
    const sessions = yield* SessionStore.Service
    const fs = yield* FSUtil.Service
    const location = yield* Location.Service
    const project = yield* fs.realPath(location.directory).pipe(Effect.catch(() => Effect.succeed(location.directory)))

    const officers = Effect.fn("Access.officers")(function* (sessionID: SessionV2.ID, agent?: AgentV2.ID) {
      const session = yield* sessions.get(sessionID)
      if (!session) return yield* new SessionV2.NotFoundError({ sessionID })
      const own = agent ?? session.agent
      const seen = new Set<string>()
      let root = session
      while (root.parentID !== undefined && !seen.has(root.parentID)) {
        seen.add(root.parentID)
        const parent = yield* sessions.get(root.parentID)
        if (!parent) break
        root = parent
      }
      return { own, owner: root.agent ?? own }
    })

    const fullAccess = Effect.fn("Access.fullAccess")(function* (sessionID: SessionV2.ID, agent?: AgentV2.ID) {
      const { owner } = yield* officers(sessionID, agent)
      if (owner === undefined) return false
      return (yield* agents.resolve(owner))?.fullAccess === true
    })

    const folders = Effect.fn("Access.folders")(function* (sessionID: SessionV2.ID, agent?: AgentV2.ID) {
      const full = yield* fullAccess(sessionID, agent)
      const { own, owner } = yield* officers(sessionID, agent)
      const scratch = [...new Set([own, owner].flatMap((id) => (id === undefined ? [] : [String(id)])))].map((id) =>
        Scratch.forAgent(id),
      )
      const allowed = [project, ...scratch]
      return { directory: project, full, folders: allowed, roots: [...allowed, ...harnessScratch()], doors }
    })

    const check = Effect.fn("Access.check")(function* (request: Request) {
      const open = yield* folders(request.sessionID, request.agent)
      if (request.need === "write") {
        const door = request.subjects.find((subject) => inside(open.doors, subject))
        if (door !== undefined)
          return yield* new DeniedError({ need: request.need, subjects: [door], reason: "plugin-door", folders: [] })
      }
      if (open.full) return
      if (request.need === "privileged")
        return yield* new DeniedError({
          need: request.need,
          subjects: request.subjects,
          reason: "full-access-required",
          folders: [],
        })
      const attachments = new Set(request.need === "read" ? (request.attachments ?? []) : [])
      const outside = request.subjects.filter((subject) => !inside(open.roots, subject) && !attachments.has(subject))
      if (outside.length > 0)
        return yield* new DeniedError({ need: request.need, subjects: outside, reason: "outside-folders", folders: [...open.folders] })
    })

    return Service.of({ check, fullAccess, folders })
  }),
)

export const node = makeLocationNode({
  service: Service,
  layer,
  deps: [Location.node, Global.node, AgentV2.node, SessionStore.node, FSUtil.node],
})
