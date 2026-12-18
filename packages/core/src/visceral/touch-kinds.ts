export * as TouchKinds from "./touch-kinds"

import { eq } from "drizzle-orm"
import { Effect } from "effect"
import type { Database } from "../database/database"
import { TouchKindTable } from "./touch-kind.sql"
import { Touch } from "./touch"

type Db = Database.Interface["db"]

export interface Listed extends Touch.Kind {
  readonly builtin: boolean
  readonly changed: boolean
}

export const MAX_IMAGE_CHARS = 131_072
export const MAX_KINDS = 64
const IMAGE = /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+=*$/

export type Refusal = "invalid_id" | "invalid_label" | "invalid_image" | "too_many"

const line = (value: unknown, limit: number) =>
  typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, limit) : ""

export const idOf = (raw: string): string =>
  raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40)

const actionField = (item: Record<string, unknown>, builtin: Touch.Kind | undefined): { readonly action?: Touch.Action } => {
  const action = "action" in item ? (item["action"] === null || item["action"] === "" ? undefined : Touch.actionOf(item["action"])) : builtin?.action
  return action === undefined ? {} : { action }
}

export const kindFrom = (raw: unknown, id: string): Touch.Kind | Refusal => {
  if (typeof raw !== "object" || raw === null) return "invalid_label"
  const item = raw as Record<string, unknown>
  const clean = idOf(id)
  if (clean === "") return "invalid_id"
  const builtin = Touch.named(clean)
  const label = line(item["label"], 40) || builtin?.label || ""
  if (label === "") return "invalid_label"
  const image = typeof item["image"] === "string" && item["image"] !== "" ? item["image"] : undefined
  if (image !== undefined && (image.length > MAX_IMAGE_CHARS || !IMAGE.test(image))) return "invalid_image"
  return {
    id: clean,
    emoji: line(item["emoji"], 16) || builtin?.emoji || "✋",
    ...(image === undefined ? {} : { image }),
    label,
    given: line(item["given"], 80) || builtin?.given || `touches you (${label.toLowerCase()})`,
    felt: line(item["felt"], 80) || builtin?.felt || `touched you (${label.toLowerCase()})`,
    manner: Touch.mannerOf(item["manner"]) ?? builtin?.manner ?? Touch.DEFAULT_MANNER,
    ...actionField(item, builtin),
    ...(item["userOnly"] === true ? { userOnly: true } : {}),
  }
}

const stored = (db: Db) =>
  db
    .select()
    .from(TouchKindTable)
    .all()
    .pipe(
      Effect.map((rows) =>
        rows.flatMap((row) => {
          try {
            const kind = kindFrom(JSON.parse(row.kind), row.id)
            return typeof kind === "string" ? [] : [kind]
          } catch {
            return []
          }
        }),
      ),
      Effect.orElseSucceed((): Touch.Kind[] => []),
    )

export const list = (db: Db): Effect.Effect<readonly Listed[]> =>
  stored(db).pipe(
    Effect.map((kinds) => {
      const byId = new Map(kinds.map((kind) => [kind.id, kind]))
      const builtins = Touch.PALETTE.map((kind): Listed => {
        const override = byId.get(kind.id)
        return { ...kind, ...override, builtin: true, changed: override !== undefined }
      })
      const custom = kinds
        .filter((kind) => Touch.named(kind.id) === undefined)
        .map((kind): Listed => ({ ...kind, builtin: false, changed: true }))
      return [...builtins, ...custom]
    }),
  )

export const offered = (db: Db): Effect.Effect<readonly Touch.Kind[]> => list(db).pipe(Effect.map(Touch.offeredTo))

export const get = (db: Db, id: string): Effect.Effect<Listed | undefined> =>
  list(db).pipe(Effect.map((kinds) => kinds.find((kind) => kind.id === idOf(id))))

export const put = (db: Db, id: string, raw: unknown, now = Date.now()): Effect.Effect<Listed | Refusal> =>
  Effect.gen(function* () {
    const kind = kindFrom(raw, id)
    if (typeof kind === "string") return kind
    const existing = yield* list(db)
    if (Touch.named(kind.id) === undefined && !existing.some((item) => item.id === kind.id))
      if (existing.filter((item) => !item.builtin).length >= MAX_KINDS) return "too_many" as const
    const serialized = JSON.stringify(kind)
    yield* db
      .insert(TouchKindTable)
      .values({ id: kind.id, kind: serialized, updated_at: now })
      .onConflictDoUpdate({ target: TouchKindTable.id, set: { kind: serialized, updated_at: now } })
      .run()
      .pipe(Effect.orDie)
    return (yield* get(db, kind.id))!
  })

export const remove = (db: Db, id: string): Effect.Effect<boolean> =>
  db
    .delete(TouchKindTable)
    .where(eq(TouchKindTable.id, idOf(id)))
    .run()
    .pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    )
