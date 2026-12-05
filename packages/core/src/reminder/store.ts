import { and, asc, eq, lte, max } from "drizzle-orm"
import { Effect } from "effect"
import type { Database } from "../database/database"
import { AgentReminderTable } from "./reminder.sql"
import { type Kind, type Repeat, nextAfter } from "./words"

type Db = Database.Interface["db"]

export type State = "primed" | "fired" | "cancelled"

export interface Reminder {
  readonly agent: string
  readonly id: number
  readonly sessionID: string
  readonly kind: Kind
  readonly description: string
  readonly everySeconds?: number
  readonly repeat?: Repeat
  readonly anchorDay?: number
  readonly dueAt: number
  readonly state: State
  readonly created: number
  readonly firedAt?: number
}

export interface Priming {
  readonly agent: string
  readonly sessionID: string
  readonly kind: Kind
  readonly description: string
  readonly everySeconds?: number
  readonly repeat?: Repeat
  readonly dueAt: number
}

type Row = typeof AgentReminderTable.$inferSelect

const reminderOf = (row: Row): Reminder => ({
  agent: row.agent,
  id: row.id,
  sessionID: row.session_id,
  kind: row.kind as Kind,
  description: row.description,
  ...(row.every_seconds === null ? {} : { everySeconds: row.every_seconds }),
  ...(row.repeat === null ? {} : { repeat: row.repeat as Repeat }),
  ...(row.anchor_day === null ? {} : { anchorDay: row.anchor_day }),
  dueAt: row.due_at,
  state: row.state as State,
  created: row.created,
  ...(row.fired_at === null ? {} : { firedAt: row.fired_at }),
})

export const get = (db: Db, agent: string, id: number): Effect.Effect<Reminder | undefined> =>
  db
    .select()
    .from(AgentReminderTable)
    .where(and(eq(AgentReminderTable.agent, agent), eq(AgentReminderTable.id, id)))
    .get()
    .pipe(
      Effect.map((row) => (row === undefined ? undefined : reminderOf(row))),
      Effect.orDie,
    )

export const list = (db: Db, agent: string): Effect.Effect<readonly Reminder[]> =>
  db
    .select()
    .from(AgentReminderTable)
    .where(eq(AgentReminderTable.agent, agent))
    .orderBy(asc(AgentReminderTable.id))
    .all()
    .pipe(
      Effect.map((rows) => rows.map(reminderOf)),
      Effect.orDie,
    )

export const prime = (db: Db, input: Priming, now: number): Effect.Effect<Reminder> =>
  Effect.gen(function* () {
    const last = yield* db
      .select({ last: max(AgentReminderTable.id) })
      .from(AgentReminderTable)
      .where(eq(AgentReminderTable.agent, input.agent))
      .get()
    const id = (last?.last ?? 0) + 1
    const row: Row = {
      agent: input.agent,
      id,
      session_id: input.sessionID,
      kind: input.kind,
      description: input.description,
      every_seconds: input.everySeconds ?? null,
      repeat: input.repeat ?? null,
      anchor_day: input.repeat === undefined ? null : new Date(input.dueAt).getDate(),
      due_at: input.dueAt,
      state: "primed",
      created: now,
      fired_at: null,
    }
    yield* db.insert(AgentReminderTable).values(row).run()
    return reminderOf(row)
  }).pipe(Effect.orDie)

const update = (db: Db, reminder: Reminder, values: Partial<Row>): Effect.Effect<Reminder> =>
  db
    .update(AgentReminderTable)
    .set(values)
    .where(and(eq(AgentReminderTable.agent, reminder.agent), eq(AgentReminderTable.id, reminder.id)))
    .returning()
    .get()
    .pipe(
      Effect.map((row) => (row === undefined ? reminder : reminderOf(row))),
      Effect.orDie,
    )

export const rearm = (db: Db, reminder: Reminder, dueAt: number, sessionID: string): Effect.Effect<Reminder> =>
  update(db, reminder, { due_at: dueAt, state: "primed", session_id: sessionID })

export const cancel = (db: Db, reminder: Reminder): Effect.Effect<Reminder> => update(db, reminder, { state: "cancelled" })

export const due = (db: Db, now: number): Effect.Effect<readonly Reminder[]> =>
  db
    .select()
    .from(AgentReminderTable)
    .where(and(eq(AgentReminderTable.state, "primed"), lte(AgentReminderTable.due_at, now)))
    .orderBy(asc(AgentReminderTable.due_at))
    .all()
    .pipe(
      Effect.map((rows) => rows.map(reminderOf)),
      Effect.orDie,
    )

export const rang = (db: Db, reminder: Reminder, now: number): Effect.Effect<Reminder> => {
  const next = reminder.repeat === undefined ? undefined : nextAfter(reminder.dueAt, reminder.repeat, now, reminder.anchorDay)
  return next === undefined
    ? update(db, reminder, { state: "fired", fired_at: now })
    : update(db, reminder, { due_at: next, fired_at: now })
}

export const forget = (db: Db, agent: string): Effect.Effect<void> =>
  db.delete(AgentReminderTable).where(eq(AgentReminderTable.agent, agent)).run().pipe(Effect.asVoid, Effect.orDie)
