import type { Argv, InferredOptionTypes } from "yargs"
import { ServerLaunchCredential } from "@novaclaw/core/server-launch-credential"
import { withNetworkOptions } from "./network-options"

const options = {
  password: {
    type: "string" as const,
    describe:
      "incoming API token for this instance (HTTP Basic password). Unset = the stored server.password, else an open server",
  },
  username: {
    type: "string" as const,
    describe: "HTTP Basic username to require alongside --password",
  },
}

export type CredentialOptions = InferredOptionTypes<typeof options>

export function withCredentialOptions<T>(yargs: Argv<T>) {
  return yargs.options(options)
}

export function withServerOptions<T>(yargs: Argv<T>) {
  return withCredentialOptions(withNetworkOptions(yargs))
}

export function applyCredentialOptions(args: Partial<CredentialOptions>): void {
  ServerLaunchCredential.set({ password: args.password, username: args.username })
}

export function warnOnIgnoredEnv(print: (line: string) => void = (line) => console.error(line)): void {
  for (const name of ["NOVACLAW_SERVER_PASSWORD", "NOVACLAW_SERVER_USERNAME"] as const) {
    if (process.env[name] === undefined) continue
    print(
      `note: ${name} is set in this shell and is IGNORED — NovaClaw takes its launch credential from ` +
        `--${name === "NOVACLAW_SERVER_PASSWORD" ? "password" : "username"} or from Settings → Instances, ` +
        `never from the environment.`,
    )
  }
}
