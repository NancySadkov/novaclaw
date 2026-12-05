import { Effect } from "effect"
import type { Database } from "../database/database"
import { VisceralScan } from "../visceral/scan"
import * as DiaryWords from "../diary/words"
import * as ReminderStore from "./store"
import {
  type Repeat,
  clockAt,
  clockOf,
  dateTimeOf,
  descriptionOf,
  nextAlarm,
  periodOf,
  repeatOf,
  secondsOf,
  whenOf,
} from "./words"

type Db = Database.Interface["db"]

export const REMINDER = "reminder"
export const REPRIME = "reprime"
export const CANCEL = "cancel"

export type Answer = { readonly set: string } | { readonly problem: string }

export interface Book {
  readonly timer: (seconds: string, description: string) => Effect.Effect<Answer>
  readonly alarm: (time: string, description: string) => Effect.Effect<Answer>
  readonly schedule: (when: string, repeat: string, description: string) => Effect.Effect<Answer>
  readonly reprime: (id: string) => Effect.Effect<Answer>
  readonly cancel: (id: string) => Effect.Effect<string | undefined>
}

const problem = (text: string): Effect.Effect<Answer> => Effect.succeed({ problem: text })
const set = (text: string): Answer => ({ set: text })

const pad = (value: number): string => String(value).padStart(2, "0")

const idOf = (written: string): number | undefined => {
  const match = /^#?(\d{1,9})$/.exec(written.trim())
  return match === null ? undefined : Number(match[1])
}

export const ringOf = (reminder: ReminderStore.Reminder, now: number): string => {
  const quoted = (name: string) => `\`${VisceralScan.write(name, [String(reminder.id)])}\``
  const tail =
    reminder.kind === "timer"
      ? ` - think ${quoted(REPRIME)} to keep timer repeating every ${reminder.everySeconds ?? 0} seconds`
      : reminder.kind === "alarm"
        ? ` - think ${quoted(REPRIME)} to repeat it tomorrow`
        : reminder.repeat === undefined || reminder.repeat === "once"
          ? ""
          : ` - think ${quoted(CANCEL)} to stop it repeating each ${periodOf(reminder.repeat)}`
  return VisceralScan.write(REMINDER, [
    reminder.kind,
    `now ${DiaryWords.dateOf(now)}, ${DiaryWords.timeAt(now)} - ${reminder.description}${tail}`,
  ])
}

export const book = (input: {
  readonly db: Db
  readonly agent: string
  readonly sessionID: string
  readonly clock: () => number
}): Book => {
  const { db, agent, sessionID, clock } = input
  const prime = (priming: Omit<ReminderStore.Priming, "agent" | "sessionID">) =>
    ReminderStore.prime(db, { ...priming, agent, sessionID }, clock())
  const named = (written: string) => {
    const id = idOf(written)
    return id === undefined ? Effect.succeed(undefined) : ReminderStore.get(db, agent, id)
  }
  return {
    timer: (secondsText, descriptionText) => {
      const seconds = secondsOf(secondsText)
      if (seconds === undefined) return problem(`write how many seconds, like 600, not ${secondsText.trim() || "nothing"}`)
      const description = descriptionOf(descriptionText)
      if (description === undefined) return problem("say what the timer is for")
      const now = clock()
      return prime({ kind: "timer", description, everySeconds: seconds, dueAt: now + seconds * 1000 }).pipe(
        Effect.map((reminder) => set(`timer ${reminder.id} set: it rings ${whenOf(reminder.dueAt, now)}`)),
      )
    },
    alarm: (timeText, descriptionText) => {
      const time = clockOf(timeText)
      if (time === undefined) return problem(`write the time of day like 07:30, not ${timeText.trim() || "nothing"}`)
      const description = descriptionOf(descriptionText)
      if (description === undefined) return problem("say what the alarm is for")
      const now = clock()
      return prime({ kind: "alarm", description, dueAt: nextAlarm(now, time) }).pipe(
        Effect.map(
          (reminder) =>
            set(`alarm ${reminder.id} set for ${pad(time.hour)}:${pad(time.minute)}: it rings ${whenOf(reminder.dueAt, now)}`),
        ),
      )
    },
    schedule: (whenText, repeatText, descriptionText) => {
      const dueAt = dateTimeOf(whenText)
      if (dueAt === undefined)
        return problem(`write the date and time like 2026-12-01T09:00, not ${whenText.trim() || "nothing"}`)
      const repeat: Repeat | undefined = repeatOf(repeatText)
      if (repeat === undefined)
        return problem(`say how often: once, daily, weekly, monthly, quarterly or yearly, not ${repeatText.trim() || "nothing"}`)
      const description = descriptionOf(descriptionText)
      if (description === undefined) return problem("say what the schedule is for")
      const now = clock()
      return prime({ kind: "schedule", description, repeat, dueAt }).pipe(
        Effect.map(
          (reminder) =>
            set(`schedule ${reminder.id} set ${repeat === "once" ? "once" : `to repeat each ${periodOf(repeat)}`}: it rings ${whenOf(reminder.dueAt, now)}`),
        ),
      )
    },
    reprime: (idText) =>
      named(idText).pipe(
        Effect.flatMap((reminder) => {
          if (reminder === undefined) return problem(`no reminder ${idText.trim()}`)
          const now = clock()
          if (reminder.kind === "schedule")
            return Effect.succeed(
              reminder.repeat === undefined || reminder.repeat === "once"
                ? { problem: `schedule ${reminder.id} was set once; set a new schedule to have it again` }
                : set(`schedule ${reminder.id} repeats by itself; its next ring is ${whenOf(reminder.dueAt, now)}`),
            )
          const dueAt =
            reminder.kind === "timer" ? now + (reminder.everySeconds ?? 0) * 1000 : nextAlarm(now, clockAt(reminder.dueAt))
          return ReminderStore.rearm(db, reminder, dueAt, sessionID).pipe(
            Effect.map((rearmed) => set(`${rearmed.kind} ${rearmed.id} primed again: it rings ${whenOf(rearmed.dueAt, now)}`)),
          )
        }),
      ),
    cancel: (idText) =>
      named(idText).pipe(
        Effect.flatMap((reminder) => {
          if (reminder === undefined) return Effect.succeed(`no reminder ${idText.trim()}`)
          if (reminder.state === "cancelled") return Effect.succeed(undefined)
          return ReminderStore.cancel(db, reminder).pipe(Effect.as(undefined))
        }),
      ),
  }
}
