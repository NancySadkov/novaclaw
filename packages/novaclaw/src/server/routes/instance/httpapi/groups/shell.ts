import { AgentJail } from "@novaclaw/core/agent-jail"
import { Schema } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/unstable/httpapi"
import { Authorization } from "../middleware/authorization"
import { InstanceContextMiddleware } from "../middleware/instance-context"
import { WorkspaceRoutingMiddleware, WorkspaceRoutingQuery } from "../middleware/workspace-routing"
import { described } from "./metadata"

const root = "/shell"

const JailPosture = Schema.Struct({
  kind: Schema.Literals(AgentJail.BACKEND_KINDS),
  fs: Schema.Boolean,
  net: Schema.Boolean,
  reason: Schema.Literals(AgentJail.CONFINEMENT_REASONS),
  probeCommand: Schema.optional(Schema.String),
  probeExit: Schema.optional(Schema.Finite),
  probeError: Schema.optional(Schema.String),
  bash: Schema.Struct({
    attended: Schema.Literals(AgentJail.BASH_DECISIONS),
    unattended: Schema.Literals(AgentJail.BASH_DECISIONS),
    unattendedSafeMode: Schema.Literals(AgentJail.BASH_DECISIONS),
    untrusted: Schema.Literals(AgentJail.BASH_DECISIONS),
  }),
})

const HostEnclosure = Schema.Struct({
  kind: Schema.Literals(AgentJail.ENCLOSURE_KINDS),
  evidence: Schema.String,
  platform: Schema.String,
})

export const ShellStatus = Schema.Struct({
  platform: Schema.String,
  agentShell: Schema.String,
  bash: Schema.NullOr(Schema.String),
  git: Schema.NullOr(Schema.String),
  jail: Schema.optional(JailPosture),
  enclosure: Schema.optional(HostEnclosure),
})

export const OfflineLayer = Schema.Struct({
  layer: Schema.Finite,
  name: Schema.String,
  active: Schema.Boolean,
  detail: Schema.optional(Schema.String),
})

export const OfflineStatus = Schema.Struct({
  enabled: Schema.Boolean,
  active: Schema.Finite,
  total: Schema.Finite,
  layers: Schema.Array(OfflineLayer),
})

export const ShellApi = HttpApi.make("shell")
  .add(
    HttpApiGroup.make("shell")
      .add(
        HttpApiEndpoint.get("status", `${root}/status`, {
          query: WorkspaceRoutingQuery,
          success: described(ShellStatus, "The agent shell substrate on this machine"),
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "shell.status",
            summary: "Shell substrate status",
            description:
              "The effective agent shell and Git executable on this machine.",
          }),
        ),
        HttpApiEndpoint.get("offline", `${root}/offline`, {
          query: WorkspaceRoutingQuery,
          success: described(OfflineStatus, "The N/8 offline-layer posture"),
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "shell.offline",
            summary: "Offline layer status",
            description:
              "The airgap posture: how many of the 9 offline layers are active, with per-layer detail (OFF-C).",
          }),
        ),
      )
      .annotateMerge(
        OpenApi.annotations({
          title: "shell",
          description: "Agent shell, Git, and offline posture.",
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
