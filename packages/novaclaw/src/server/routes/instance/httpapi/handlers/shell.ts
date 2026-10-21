import { AgentJail } from "@novaclaw/core/agent-jail"
import { Git } from "@novaclaw/core/git"
import { Offline } from "@novaclaw/core/offline"
import { Shell } from "@novaclaw/core/shell"
import { which } from "@novaclaw/core/util/which"
import { Effect } from "effect"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import { InstanceHttpApi } from "../api"

const status = () => {
  const agentShell = Shell.agentDefault()
  const bash = process.platform === "win32" ? (Shell.name(agentShell) === "bash" ? agentShell : null) : (which("bash") ?? null)
  const git = Git.binary()
  return {
    platform: process.platform,
    agentShell,
    bash,
    git: git === "git" ? (which("git") ?? null) : git,
    jail: AgentJail.postureWire(AgentJail.posture()),
    enclosure: AgentJail.enclosure(),
  }
}

export const shellHandlers = HttpApiBuilder.group(InstanceHttpApi, "shell", (handlers) =>
  Effect.gen(function* () {
    return handlers
      .handle(
        "status",
        Effect.fn("ShellHttpApi.status")(function* () {
          return status()
        }),
      )
      .handle(
        "offline",
        Effect.fn("ShellHttpApi.offline")(function* () {
          const offline = yield* Offline.Service
          return offline.manifest()
        }),
      )
  }),
)
