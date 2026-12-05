import * as http from "node:http"
import { getCACertificates, setDefaultCACertificates } from "node:tls"
import { app } from "electron"
import { preferAppEnv } from "./server"

type Logger = { warn(message: string, error?: unknown): void }

export function refreshProxyEnvironment(logger: Logger) {
  for (const key of ["NO_PROXY", "no_proxy"]) {
    const items = (process.env[key] ?? "")
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean)
    for (const host of ["127.0.0.1", "localhost", "::1"]) {
      if (!items.some((value) => value.toLowerCase() === host)) items.push(host)
    }
    process.env[key] = items.join(",")
  }
  try {
    ;(http as any).setGlobalProxyFromEnv()
  } catch (error) {
    logger.warn("failed to load proxy environment", error)
  }
}

export function prepareProcessEnvironment(logger: Logger) {
  try {
    setDefaultCACertificates([...new Set([...getCACertificates("default"), ...getCACertificates("system")])])
  } catch (error) {
    logger.warn("failed to load system certificates", error)
  }
  refreshProxyEnvironment(logger)
  app.commandLine.appendSwitch("proxy-bypass-list", "<-loopback>")
  app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion")
  if (!app.isPackaged) app.commandLine.appendSwitch("remote-debugging-port", "9222")
  else {
    const requested = process.argv
      .map((arg) => /^--debug-port(?:=(.*))?$/.exec(arg))
      .find((match) => match !== null)?.[1]
    if (requested !== undefined) {
      const port = Number(requested === "" ? 9222 : requested)
      if (Number.isInteger(port) && port > 0 && port < 65536) {
        app.commandLine.appendSwitch("remote-debugging-port", String(port))
        logger.warn("remote debugging enabled by --debug-port", { port })
      } else {
        logger.warn("ignoring an invalid --debug-port", { requested })
      }
    }
  }
}

export function prepareLocalEnvironment(logger: Logger) {
  preferAppEnv()
  refreshProxyEnvironment(logger)
}
