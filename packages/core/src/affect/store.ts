export * as AffectStore from "./store"

import { asc, eq, and, lte } from "drizzle-orm"
import { Effect } from "effect"
import type { Database } from "../database/database"
import { SessionAffectTable, SessionStimulusTable } from "./affect.sql"
import { AffectEngine } from "./engine"
import { AffectSensitivity } from "./sensitivity"

type Db = Database.Interface["db"]

export const MAX_TEXT = 400
export const MAX_SUBJECT = 80

const text = (value: unknown, limit: number) =>
  typeof value === "string" && value.trim() !== "" ? value.replace(/\s+/g, " ").trim().slice(0, limit) : undefined

const number = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : undefined)

export const stimulusOf = (raw: unknown): AffectEngine.Stimulus | undefined => {
  if (typeof raw !== "object" || raw === null) return undefined
  const item = raw as Record<string, unknown>
  const emotion = text(item["emotion"], 40)?.toLowerCase()
  const set = number(item["set"])
  const lock = typeof item["lock"] === "boolean" ? item["lock"] : undefined
  const part =
    item["part"] === "sharp" || item["part"] === "lingering" || item["part"] === "cap" || item["part"] === "floor" ? item["part"] : undefined
  const every = number(item["every"])
  const halfLife = item["halfLife"] === "never" ? Number.POSITIVE_INFINITY : number(item["halfLife"])
  const fade = number(item["fade"])
  const scale = number(item["scale"])
  const realTime = typeof item["realTime"] === "boolean" ? item["realTime"] : undefined
  const closed = typeof item["closed"] === "boolean" ? item["closed"] : undefined
  if (closed !== undefined) return { emotion: "", strength: 0, closed }
  const manual = item["manual"] === true
  if (item["forget"] === true) {
    if (emotion === undefined) return undefined
    const named = text(item["subject"], MAX_SUBJECT)
    return { emotion, strength: 0, forget: true, ...(named === undefined ? {} : { subject: named }) }
  }
  const steering =
    set !== undefined ||
    lock !== undefined ||
    fade !== undefined ||
    part !== undefined ||
    scale !== undefined ||
    realTime !== undefined ||
    every !== undefined ||
    halfLife !== undefined
  const grade = AffectSensitivity.isGrade(item["grade"]) ? item["grade"] : undefined
  const cap = number(item["cap"])
  const strength = number(item["strength"]) ?? (steering || grade !== undefined ? 0 : undefined)
  if (emotion === undefined || strength === undefined || (strength === 0 && !steering && grade === undefined)) return undefined
  const subject = text(item["subject"], MAX_SUBJECT)
  const source = text(item["source"], 80)
  const template = text(item["template"], MAX_TEXT)
  const pulse = text(item["pulse"], MAX_TEXT)
  const reflex = text(item["reflex"], MAX_TEXT)
  const reflexAt = number(item["reflexAt"])
  const dynamics = typeof item["dynamics"] === "object" && item["dynamics"] !== null ? item["dynamics"] : undefined
  return {
    emotion,
    strength: Math.max(-1, Math.min(1, strength)),
    ...(subject === undefined ? {} : { subject }),
    ...(source === undefined ? {} : { source }),
    ...(template === undefined ? {} : { template }),
    ...(pulse === undefined ? {} : { pulse }),
    ...(reflex === undefined ? {} : { reflex }),
    ...(reflexAt === undefined ? {} : { reflexAt }),
    ...(dynamics === undefined ? {} : { dynamics }),
    ...(set === undefined ? {} : { set: Math.max(0, Math.min(1, set)) }),
    ...(lock === undefined ? {} : { lock }),
    ...(part === undefined || !steering ? {} : { part }),
    ...(fade === undefined ? {} : { fade: Math.max(0, Math.min(1, fade)) }),
    ...(scale === undefined ? {} : { scale }),
    ...(realTime === undefined ? {} : { realTime }),
    ...(every === undefined ? {} : { every }),
    ...(halfLife === undefined ? {} : { halfLife }),
    ...(grade === undefined ? {} : { grade }),
    ...(cap === undefined ? {} : { cap: Math.max(0, Math.min(1, cap)) }),
    ...(manual ? { manual } : {}),
  }
}

export const load = (db: Db, sessionID: string, now = Date.now()): Effect.Effect<AffectEngine.State> =>
  db
    .select({ state: SessionAffectTable.state })
    .from(SessionAffectTable)
    .where(eq(SessionAffectTable.session_id, sessionID))
    .get()
    .pipe(
      Effect.map((row) => AffectEngine.restore(row?.state, now)),
      Effect.orElseSucceed(() => AffectEngine.create(now)),
    )

export const save = (db: Db, sessionID: string, state: AffectEngine.State, now = Date.now()): Effect.Effect<void> => {
  const serialized = AffectEngine.serialize(state)
  return db
    .insert(SessionAffectTable)
    .values({ session_id: sessionID, state: serialized, updated_at: now })
    .onConflictDoUpdate({ target: SessionAffectTable.session_id, set: { state: serialized, updated_at: now } })
    .run()
    .pipe(Effect.ignore)
}

const wire = (stimulus: AffectEngine.Stimulus) =>
  stimulus.halfLife === Number.POSITIVE_INFINITY ? { ...stimulus, halfLife: "never" } : stimulus

export const enqueue = (
  db: Db,
  sessionID: string,
  stimuli: readonly AffectEngine.Stimulus[],
  now = Date.now(),
): Effect.Effect<number> =>
  stimuli.length === 0
    ? Effect.succeed(0)
    : db
        .insert(SessionStimulusTable)
        .values(stimuli.map((stimulus) => ({ session_id: sessionID, stimulus: JSON.stringify(wire(stimulus)), at: now })))
        .run()
        .pipe(Effect.as(stimuli.length), Effect.orElseSucceed(() => 0))

const pendingRows = (db: Db, sessionID: string) =>
  db
    .select()
    .from(SessionStimulusTable)
    .where(eq(SessionStimulusTable.session_id, sessionID))
    .orderBy(asc(SessionStimulusTable.id))
    .all()

export const stirs = (stimulus: AffectEngine.Stimulus): boolean =>
  stimulus.closed === undefined &&
  stimulus.forget !== true &&
  stimulus.set === undefined &&
  stimulus.lock === undefined &&
  stimulus.fade === undefined &&
  stimulus.part === undefined &&
  stimulus.scale === undefined &&
  stimulus.realTime === undefined &&
  stimulus.every === undefined &&
  stimulus.halfLife === undefined &&
  (stimulus.strength > 0 || stimulus.grade !== undefined)

const parsed = (raw: string): AffectEngine.Stimulus | undefined => {
  try {
    return stimulusOf(JSON.parse(raw))
  } catch {
    return undefined
  }
}

const apply = (state: AffectEngine.State, rows: readonly { stimulus: string; at: number }[], now: number) => {
  for (const row of rows) {
    const stimulus = parsed(row.stimulus)
    if (stimulus !== undefined) AffectEngine.stimulate(state, stimulus, Math.min(now, Math.max(state.wallAt, row.at)))
  }
  AffectEngine.idle(state, now)
}

export const absorb = (db: Db, sessionID: string, state: AffectEngine.State, now = Date.now()): Effect.Effect<number> =>
  Effect.gen(function* () {
    const rows = yield* pendingRows(db, sessionID)
    if (rows.length === 0) return 0
    yield* db
      .delete(SessionStimulusTable)
      .where(and(eq(SessionStimulusTable.session_id, sessionID), lte(SessionStimulusTable.id, rows.at(-1)!.id)))
      .run()
    apply(state, rows, now)
    return rows.length
  }).pipe(Effect.orElseSucceed(() => 0))

export const peek = (db: Db, sessionID: string, now = Date.now()): Effect.Effect<AffectEngine.State> =>
  Effect.gen(function* () {
    const state = yield* load(db, sessionID, now)
    const rows = yield* pendingRows(db, sessionID).pipe(Effect.orElseSucceed(() => []))
    apply(state, rows, now)
    return state
  })

export const forget = (db: Db, sessionID: string): Effect.Effect<void> =>
  Effect.all([
    db.delete(SessionAffectTable).where(eq(SessionAffectTable.session_id, sessionID)).run(),
    db.delete(SessionStimulusTable).where(eq(SessionStimulusTable.session_id, sessionID)).run(),
  ]).pipe(Effect.ignore)
