import { Effect } from "effect"
import { UI } from "../ui"
import { effectCmd } from "../effect-cmd"
import { resolveNetworkOptions } from "../network"
import { withServerOptions, applyCredentialOptions, warnOnIgnoredEnv } from "../credential-options"
import { Flag } from "@novaclaw/core/flag/flag"
import { ServerLaunchCredential } from "@novaclaw/core/server-launch-credential"
import { memoMap } from "@novaclaw/core/effect/memo-map"
import open from "open"
import { networkInterfaces } from "os"
import { CommandSpec } from "../command-spec"

function getNetworkIPs() {
  const nets = networkInterfaces()
  const results: string[] = []

  for (const name of Object.keys(nets)) {
    const net = nets[name]
    if (!net) continue

    for (const netInfo of net) {
      if (netInfo.internal || netInfo.family !== "IPv4") continue

      if (netInfo.address.startsWith("172.")) continue

      results.push(netInfo.address)
    }
  }

  return results
}

export const WebCommand = effectCmd({
  ...CommandSpec.web,
  instance: false,
  builder: (yargs) => withServerOptions(yargs),
  handler: Effect.fn("Cli.web")(function* (args) {
    applyCredentialOptions(args)
    warnOnIgnoredEnv((line) => UI.println(UI.Style.TEXT_WARNING_BOLD + "!  " + line))
    const { Server } = yield* Effect.promise(() => import("../../server/server"))
    if (!ServerLaunchCredential.isSet()) {
      UI.println(
        UI.Style.TEXT_WARNING_BOLD +
          "!  no --password given and no stored token, so this instance accepts unauthenticated requests.",
      )
    }
    const opts = yield* resolveNetworkOptions(args)
    const server = yield* Effect.promise(() => Server.listen({ ...opts, memoMap }))
    UI.empty()
    UI.println(UI.logo("  "))
    UI.empty()

    if (opts.hostname === "0.0.0.0") {
      const localhostUrl = `http://localhost:${server.port}`
      UI.println(UI.Style.TEXT_INFO_BOLD + "  Local access:      ", UI.Style.TEXT_NORMAL, localhostUrl)

      const networkIPs = getNetworkIPs()
      if (networkIPs.length > 0) {
        for (const ip of networkIPs) {
          UI.println(
            UI.Style.TEXT_INFO_BOLD + "  Network access:    ",
            UI.Style.TEXT_NORMAL,
            `http://${ip}:${server.port}`,
          )
        }
      }

      if (opts.mdns) {
        UI.println(
          UI.Style.TEXT_INFO_BOLD + "  mDNS:              ",
          UI.Style.TEXT_NORMAL,
          `${opts.mdnsDomain}:${server.port}`,
        )
      }

      if (!Flag.NOVACLAW_NO_OPEN) open(localhostUrl).catch(() => {})
    } else {
      const displayUrl = server.url.toString()
      UI.println(UI.Style.TEXT_INFO_BOLD + "  Web interface:    ", UI.Style.TEXT_NORMAL, displayUrl)
      if (!Flag.NOVACLAW_NO_OPEN) open(displayUrl).catch(() => {})
    }

    yield* Effect.never
  }),
})
