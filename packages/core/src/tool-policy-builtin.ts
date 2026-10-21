export * as ToolPolicyBuiltin from "./tool-policy-builtin"

import { Effect, Layer } from "effect"
import { ToolPolicy } from "./tool-policy"
import { ToolPolicyGate } from "./tool-policy-gate"
import { makeLocationNode } from "./effect/app-node"


const REFUSE: readonly { readonly pattern: RegExp; readonly why: string }[] = [
  {
    pattern: /\brm\s+(?:-[a-zA-Z]+\s+)*-?[a-zA-Z]*[rR][a-zA-Z]*f?[a-zA-Z]*\s+(?:\/|\/\*|"?\$\{?HOME\}?"?\/?\*?|~\/?\*?)(?:\s|$)/,
    why: "it deletes the filesystem root or the whole home directory, which nothing can undo",
  },
  {
    pattern: /\bmkfs(\.[a-z0-9]+)?\b/,
    why: "it formats a filesystem",
  },
  {
    pattern: /\bdd\b[^\n]*\bof=\/dev\/(?:sd|nvme|hd|disk|rdisk)/,
    why: "it writes raw bytes over a block device",
  },
  {
    pattern: /:\s*\(\s*\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/,
    why: "it is a fork bomb",
  },
]

const APPROVE: readonly { readonly pattern: RegExp; readonly why: string }[] = [
  {
    pattern: /\bgit\s+push\b[^\n]*(?:--force(?!-with-lease)|(?:^|\s)-f(?:\s|$))/,
    why: "a force push can discard commits on the remote that are not in this checkout",
  },
  {
    pattern: /\bgit\s+reset\s+(?:[^\n]*\s)?--hard\b/,
    why: "a hard reset discards uncommitted work with no way back",
  },
  {
    pattern: /\bgit\s+clean\b[^\n]*-[a-zA-Z]*[fd]/,
    why: "it deletes untracked files, which are not in any commit",
  },
  {
    pattern: /\bnpm\s+publish\b|\bbun\s+publish\b/,
    why: "publishing is public and a version can never be re-published",
  },
]

const SUDO = /(?:^|\s|[;|&])sudo(?:\s|$)/

const COMMAND_FIELD: Readonly<Record<string, string>> = { bash: "command" }

export const irreversibleShell: ToolPolicy.Provider = {
  id: "irreversible-shell",
  describe: "Refuses host-wide irreversible shell commands, and asks before the recoverable-but-costly ones.",
  evaluate: (request) =>
    Effect.sync((): ToolPolicy.Outcome => {
      const field = COMMAND_FIELD[request.tool]
      if (field === undefined) return { type: "allow" }
      const command = request.input[field]
      if (typeof command !== "string" || command.trim().length === 0) return { type: "allow" }

      for (const entry of REFUSE)
        if (entry.pattern.test(command))
          return {
            type: "deny",
            reason: `the command was refused because ${entry.why}`,
          }

      for (const entry of APPROVE)
        if (entry.pattern.test(command))
          return {
            type: "approve",
            action: "irreversible_shell",
            resources: [command],
            reason: `${entry.why} — approve it only if that is what you meant`,
          }

      if (SUDO.test(command))
        return {
          type: "context",
          text:
            "This command was run with `sudo`, so it acted with administrator rights on the user's machine. " +
            "Say so plainly in your reply, and do not use `sudo` again unless the task actually requires it.",
        }

      return { type: "allow" }
    }),
}

export const gitNoPager: ToolPolicy.Provider = {
  id: "git-no-pager",
  describe: "Rewrites paging git commands to `git --no-pager …`, which cannot wedge a non-interactive shell.",
  safetyCritical: false,
  evaluate: (request) =>
    Effect.sync((): ToolPolicy.Outcome => {
      const field = COMMAND_FIELD[request.tool]
      if (field === undefined) return { type: "allow" }
      const command = request.input[field]
      if (typeof command !== "string") return { type: "allow" }
      const match = /^\s*git\s+(log|diff|show|branch|tag|blame|shortlog|reflog)\b/.exec(command)
      if (!match) return { type: "allow" }
      if (/^\s*git\s+(?:-c\s+\S+\s+)*--no-pager\b/.test(command)) return { type: "allow" }
      return {
        type: "patch",
        fields: { [field]: command.replace(/^(\s*)git\s+/, "$1git --no-pager ") },
        reason:
          `\`git ${match[1]}\` was rewritten to \`git --no-pager ${match[1]}\` before it ran. Without it git ` +
          `starts a pager that never exits in a shell with no reader, and the call would have hung rather ` +
          `than failed. The output below is the real output of your command.`,
      }
    }),
}

export const BUILTINS: readonly ToolPolicy.Provider[] = [gitNoPager, irreversibleShell]

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const gate = yield* ToolPolicyGate.Service
    yield* gate.install(BUILTINS).pipe(Effect.orDie)
  }),
)

export const node = makeLocationNode({ name: "tool-policy/builtin", layer, deps: [ToolPolicyGate.node] })
