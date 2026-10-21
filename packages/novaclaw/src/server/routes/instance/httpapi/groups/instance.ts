import { Agent } from "@/agent/agent"
import { Command } from "@/command"
import { Schema } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/unstable/httpapi"
import { Authorization } from "../middleware/authorization"
import { InstanceContextMiddleware } from "../middleware/instance-context"
import {
  WorkspaceRoutingMiddleware,
  WorkspaceRoutingQuery,
  WorkspaceRoutingQueryFields,
} from "../middleware/workspace-routing"
import { described } from "./metadata"

const PathInfo = Schema.Struct({
  home: Schema.String,
  state: Schema.String,
  config: Schema.String,
  data: Schema.String,
  worktree: Schema.String,
  directory: Schema.String,
  roots: Schema.Array(Schema.String),
  scratchDir: Schema.optional(Schema.String),
  places: Schema.optional(Schema.Array(Schema.Struct({ name: Schema.String, path: Schema.String }))),
  cache: Schema.optional(Schema.String),
  tmp: Schema.optional(Schema.String),
  log: Schema.optional(Schema.String),
  db: Schema.optional(Schema.String),
  instanceHome: Schema.optional(Schema.String),
}).annotate({ identifier: "Path" })

const AppManifest = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  icon: Schema.optional(Schema.String),
  accent: Schema.optional(Schema.String),
  subtitle: Schema.optional(Schema.String),
  open: Schema.Struct({ type: Schema.Literals(["route", "url", "prompt"]), value: Schema.String }),
  createdAt: Schema.Finite,
  updatedAt: Schema.Finite,
}).annotate({ identifier: "AppManifest" })

const AppRegisterPayload = Schema.Struct({
  id: Schema.optional(Schema.String),
  title: Schema.String,
  icon: Schema.optional(Schema.String),
  accent: Schema.optional(Schema.String),
  subtitle: Schema.optional(Schema.String),
  open: Schema.Struct({ type: Schema.Literals(["route", "url", "prompt"]), value: Schema.String }),
})

export class ApiAppRegisterError extends Schema.ErrorClass<ApiAppRegisterError>("AppRegisterError")(
  {
    name: Schema.Literal("AppRegisterError"),
    data: Schema.Struct({ message: Schema.String }),
  },
  { httpApiStatus: 400 },
) {}

export
const SchedulerDevice = Schema.Struct({
  deviceKey: Schema.String,
  concurrency: Schema.Int,
  minRunMs: Schema.Int,
  locality: Schema.Literals(["local", "lan", "remote"]).pipe(Schema.optional),
  inFlightInteractive: Schema.Array(Schema.String),
  inFlightBatch: Schema.Array(Schema.String),
  inFlightMidTurn: Schema.Array(Schema.String),
  waiting: Schema.Array(Schema.String),
  inFlightHoldMs: Schema.Record(Schema.String, Schema.Int),
  queue: Schema.Array(Schema.String),
})

const SchedulerModelRecovery = Schema.Struct({
  failures: Schema.Int,
  next: Schema.Number,
  reason: Schema.optional(Schema.String),
})

const SchedulerModel = Schema.Struct({
  key: Schema.String,
  label: Schema.String,
  assigned: Schema.Boolean,
  officers: Schema.Array(Schema.String),
  state: Schema.Literals(["idle", "connecting", "generating", "retrying"]),
  recovery: Schema.optional(SchedulerModelRecovery),
})

const SchedulerSnapshot = Schema.Struct({
  devices: Schema.Array(SchedulerDevice),
  models: Schema.Array(SchedulerModel),
})

const DiagnosisStatus = Schema.Literals(["problem", "warning", "unknown", "ok"])

const DiagnosisSignal = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  status: DiagnosisStatus,
  detail: Schema.optional(Schema.String),
  action: Schema.optional(Schema.String),
})

const Diagnosis = Schema.Struct({
  overall: DiagnosisStatus,
  headline: Schema.String,
  signals: Schema.Array(DiagnosisSignal),
})

const DiagnosisQuery = Schema.Struct({
  ...WorkspaceRoutingQueryFields,
  probe: Schema.optional(Schema.Literals(["provider"])),
})

const StallFailure = Schema.Struct({
  kind: Schema.String,
  latest: Schema.String,
  count: Schema.Number,
  lastAt: Schema.Number,
  lastSession: Schema.optional(Schema.String),
})

const StallTaxonomyResponse = Schema.Struct({
  startedAt: Schema.Number,
  now: Schema.Number,
  total: Schema.Number,
  failures: Schema.Array(StallFailure),
  recoveries: Schema.Array(Schema.Struct({ name: Schema.String, count: Schema.Number })),
  recent: Schema.Array(
    Schema.Struct({ at: Schema.Number, cause: Schema.String, session: Schema.optional(Schema.String) }),
  ),
})

export const InstancePaths = {
  dispose: "/instance/dispose",
  path: "/path",
  command: "/command",
  agent: "/agent",
  app: "/app",
  scheduler: "/scheduler/snapshot",
  diagnosis: "/api/diagnosis",
  stalls: "/api/stall-taxonomy",
} as const

export const InstanceApi = HttpApi.make("instance")
  .add(
    HttpApiGroup.make("instance")
      .add(
        HttpApiEndpoint.post("dispose", InstancePaths.dispose, {
          query: WorkspaceRoutingQuery,
          success: described(Schema.Boolean, "Instance disposed"),
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "instance.dispose",
            summary: "Dispose instance",
            description: "Clean up and dispose the current NovaClaw instance, releasing all resources.",
          }),
        ),
        HttpApiEndpoint.get("path", InstancePaths.path, {
          query: WorkspaceRoutingQuery,
          success: PathInfo,
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "path.get",
            summary: "Get paths",
            description:
              "Retrieve the current working directory and related path information for the NovaClaw instance.",
          }),
        ),
        HttpApiEndpoint.get("command", InstancePaths.command, {
          query: WorkspaceRoutingQuery,
          success: described(Schema.Array(Command.Info), "List of commands"),
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "command.list",
            summary: "List commands",
            description: "Get a list of all available commands in the NovaClaw system.",
          }),
        ),
        HttpApiEndpoint.get("agent", InstancePaths.agent, {
          query: WorkspaceRoutingQuery,
          success: described(Schema.Array(Agent.Info), "List of agents"),
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "app.agents",
            summary: "List agents",
            description: "Get a list of all available AI agents in the NovaClaw system.",
          }),
        ),
        HttpApiEndpoint.get("diagnosis", InstancePaths.diagnosis, {
          query: DiagnosisQuery,
          success: described(Diagnosis, "One composed answer to whether anything is wrong"),
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "instance.diagnosis",
            summary: "Diagnose this instance",
            description:
              "Compose storage, conversation store, memory, scheduler and provider readings into one " +
              "verdict. " +
              "Nothing costs egress unless probe=provider is passed, so opening a diagnostics screen never contacts anyone.",
          }),
        ),
        HttpApiEndpoint.get("scheduler", InstancePaths.scheduler, {
          query: WorkspaceRoutingQuery,
          success: described(SchedulerSnapshot, "Devices, and every catalog model with its assignment and reconnect state"),
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "instance.scheduler",
            summary: "Scheduler snapshot",
            description:
              "Per-device in-flight and waiting sessions plus the FIFO queue, and the server's own model view — " +
              "existence, assignment by a running officer, and reconnect state — so no client derives either.",
          }),
        ),
        HttpApiEndpoint.get("stalls", InstancePaths.stalls, {
          success: described(StallTaxonomyResponse, "Drain failures and recoveries, folded by cause for this process"),
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "instance.stalls",
            summary: "Failure and stall taxonomy",
            description:
              "Every drain failure this process has seen, folded by cause, with the recovery events that " +
              "answered them. Counted where the failure is decided, so it costs one map increment and " +
              "reads no log file; the window is this process's lifetime, which `startedAt` states.",
          }),
        ),
        HttpApiEndpoint.get("appList", InstancePaths.app, {
          query: WorkspaceRoutingQuery,
          success: described(Schema.Array(AppManifest), "Persisted home-app manifests"),
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "app.list",
            summary: "List home apps",
            description: "List persisted home-app manifests (agent- or user-registered launchers).",
          }),
        ),
        HttpApiEndpoint.post("appRegister", InstancePaths.app, {
          query: WorkspaceRoutingQuery,
          payload: AppRegisterPayload,
          success: described(AppManifest, "The persisted manifest"),
          error: ApiAppRegisterError,
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "app.register",
            summary: "Register a home app",
            description:
              "Register (or update, by id) a home-app manifest: a launcher tile opening a route, URL, or chat prompt.",
          }),
        ),
        // ⚠️ Removing an app lives on the /api/* contract (`protocol/groups/app.ts`), NOT here.
        // This group is the LEGACY surface, pinned shrink-only by ruling 11, and adding `/app/:id`
        // grew it — `sdk-js`'s legacy-path ledger caught it immediately and named the remedy.
      )
      .annotateMerge(
        OpenApi.annotations({
          title: "instance",
          description: "Experimental HttpApi instance read routes.",
        }),
      )
      .middleware(InstanceContextMiddleware)
      .middleware(WorkspaceRoutingMiddleware)
      .middleware(Authorization),
  )
  .annotateMerge(
    OpenApi.annotations({
      title: "novaclaw experimental HttpApi",
      version: "0.0.1",
      description: "Experimental HttpApi surface for selected instance routes.",
    }),
  )
