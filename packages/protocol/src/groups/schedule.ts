import { Context, Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, HttpApiMiddleware, HttpApiSchema, OpenApi } from "effect/unstable/httpapi"
import { InvalidRequestError } from "../errors"


const Hour = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 23 }))
const Minute = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 59 }))
const MonthDay = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 31 }))
const Month = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 12 }))
const Weekday = Schema.Literals([0, 1, 2, 3, 4, 5, 6])
const TzOffsetMin = Schema.Int.check(Schema.isBetween({ minimum: -1440, maximum: 1440 }))
const DurationMinutes = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1440 }))
const HeartbeatMinutes = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1440 }))

const HM = Schema.Struct({ hour: Hour, minute: Minute })
const Zone = Schema.optional(Schema.String)

export const Recurrence = Schema.Union([
  Schema.Struct({ kind: Schema.Literals(["once"]), at: Schema.Finite }),
  Schema.Struct({ kind: Schema.Literals(["daily"]), time: HM, zone: Zone }),
  Schema.Struct({
    kind: Schema.Literals(["weekly"]),
    time: HM,
    weekdays: Schema.Array(Weekday).check(Schema.isMinLength(1)),
    zone: Zone,
  }),
  Schema.Struct({ kind: Schema.Literals(["monthly"]), time: HM, day: MonthDay, zone: Zone }),
  Schema.Struct({ kind: Schema.Literals(["yearly"]), time: HM, month: Month, day: MonthDay, zone: Zone }),
]).annotate({ identifier: "Schedule.Recurrence" })

export const Schedule = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  recurrence: Recurrence,
  tzOffsetMin: TzOffsetMin,
  prompt: Schema.String,
  agent: Schema.String,
  durationMinutes: DurationMinutes,
  heartbeatMinutes: HeartbeatMinutes,
  escalateOnFailure: Schema.Boolean,
  enabled: Schema.Boolean,
  nextFireAt: Schema.NullOr(Schema.Finite),
  lastFiredAt: Schema.NullOr(Schema.Finite),
  timeCreated: Schema.Finite,
  timeUpdated: Schema.Finite,
}).annotate({ identifier: "Schedule.Schedule" })

const Fire = Schema.Struct({
  id: Schema.String,
  scheduleId: Schema.String,
  occurrenceMillis: Schema.Finite,
  firedAt: Schema.Finite,
  outcome: Schema.Literals(["pending", "confirmed", "failed", "cancelled"]),
  windowEndAt: Schema.Finite,
  lastHeartbeatAt: Schema.NullOr(Schema.Finite),
  confirmedAt: Schema.NullOr(Schema.Finite),
  failedAt: Schema.NullOr(Schema.Finite),
  escalatedAt: Schema.NullOr(Schema.Finite),
  nextHeartbeatAt: Schema.NullOr(Schema.Finite),
}).annotate({ identifier: "Schedule.Fire" })

export const CreateInput = Schema.Struct({
  title: Schema.optional(Schema.String),
  recurrence: Recurrence,
  tzOffsetMin: Schema.optional(TzOffsetMin),
  prompt: Schema.String,
  durationMinutes: Schema.optional(DurationMinutes),
  heartbeatMinutes: Schema.optional(HeartbeatMinutes),
  escalateOnFailure: Schema.optional(Schema.Boolean),
  enabled: Schema.optional(Schema.Boolean),
}).annotate({ identifier: "Schedule.CreateInput" })

const UpdateInput = Schema.Struct({
  title: Schema.optional(Schema.String),
  recurrence: Schema.optional(Recurrence),
  tzOffsetMin: Schema.optional(TzOffsetMin),
  prompt: Schema.optional(Schema.String),
  durationMinutes: Schema.optional(DurationMinutes),
  heartbeatMinutes: Schema.optional(HeartbeatMinutes),
  escalateOnFailure: Schema.optional(Schema.Boolean),
  enabled: Schema.optional(Schema.Boolean),
}).annotate({ identifier: "Schedule.UpdateInput" })

const ConfirmInput = Schema.Struct({ occurrenceMillis: Schema.Finite }).annotate({ identifier: "Schedule.ConfirmInput" })

export const makeScheduleGroup = <LocationId extends HttpApiMiddleware.AnyId, LocationService>(
  locationMiddleware: Context.Key<LocationId, LocationService>,
) =>
  HttpApiGroup.make("server.schedule")
    .add(
      HttpApiEndpoint.get("schedule.list", "/api/agent/:agentID/schedule", {
        params: { agentID: Schema.String },
        success: Schema.Array(Schedule),
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "v2.schedule.list",
          summary: "List an agent's schedules",
          description: "Retrieve the agent's scheduled tasks with their next-fire times.",
        }),
      ),
    )
    .add(
      HttpApiEndpoint.post("schedule.create", "/api/agent/:agentID/schedule", {
        params: { agentID: Schema.String },
        payload: CreateInput,
        success: Schedule,
        error: InvalidRequestError,
      })
        .middleware(locationMiddleware)
        .annotateMerge(
          OpenApi.annotations({
            identifier: "v2.schedule.create",
            summary: "Create an agent schedule",
            description:
              "Schedule a repeatable or one-shot work window. The recurrence is structured (once/daily/weekly/monthly/yearly); the agent receives a task and periodic reminders until it confirms completion.",
          }),
        ),
    )
    .add(
      HttpApiEndpoint.patch("schedule.update", "/api/agent/:agentID/schedule/:id", {
        params: { agentID: Schema.String, id: Schema.String },
        payload: UpdateInput,
        success: Schedule,
        error: InvalidRequestError,
      })
        .middleware(locationMiddleware)
        .annotateMerge(
          OpenApi.annotations({
            identifier: "v2.schedule.update",
            summary: "Update an agent schedule",
            description:
              "Patch an agent's scheduled task — pause/resume it (enabled), or change its title, prompt, or recurrence. The next-fire time is recomputed; a disabled schedule has none.",
          }),
        ),
    )
    .add(
      HttpApiEndpoint.delete("schedule.remove", "/api/agent/:agentID/schedule/:id", {
        params: { agentID: Schema.String, id: Schema.String },
        success: HttpApiSchema.NoContent,
        error: InvalidRequestError,
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "v2.schedule.remove",
          summary: "Remove an agent schedule",
          description: "Delete an agent's scheduled task by id.",
        }),
      ),
    )
    .add(
      HttpApiEndpoint.get("schedule.fires.list", "/api/agent/:agentID/schedule/fires", {
        params: { agentID: Schema.String },
        success: Schema.Array(Fire),
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "v2.schedule.fires.list",
          summary: "List recent schedule fires",
          description: "Recent scheduled runs for one agent, newest first.",
        }),
      ),
    )
    .add(
      HttpApiEndpoint.post("schedule.confirm", "/api/agent/:agentID/schedule/:id/confirm", {
        params: { agentID: Schema.String, id: Schema.String },
        payload: ConfirmInput,
        success: Fire,
        error: InvalidRequestError,
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "v2.schedule.confirm",
          summary: "Confirm a scheduled window",
          description: "Mark one occurrence of an agent's task complete before its window closes.",
        }),
      ),
    )
    .annotateMerge(OpenApi.annotations({ title: "schedule", description: "Agent work windows and completion." }))
