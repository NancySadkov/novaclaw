import { app, dialog } from "electron"
import { desktopExecutableName, desktopHelp, desktopOptionError, parseDesktopInvocation } from "./desktop-cli"
import { prepareInstanceHome } from "./instance-home"
import { guardStdio } from "./stdio-guard"

const executable = desktopExecutableName(process.execPath)
const invocation = parseDesktopInvocation(process.argv)

if (invocation.action === "help") {
  process.stdout.write(desktopHelp(executable))
  app.exit(0)
} else if (invocation.action === "version") {
  process.stdout.write(`${app.getVersion()}\n`)
  app.exit(0)
} else if (invocation.action === "error") {
  process.stderr.write(desktopOptionError(executable, invocation.message))
  app.exit(2)
} else {
  const options = invocation.options
  const startupFailed = (error: unknown) => {
    if (options.mode === "server") {
      process.stderr.write(`NovaClaw server failed: ${error instanceof Error ? error.message : String(error)}\n`)
    } else {
      console.error("Desktop startup failed", error)
      dialog.showErrorBox("NovaClaw could not start", "Desktop startup failed. Please try again.")
    }
    app.exit(1)
  }
  try {
    const home =
      options.mode === "server"
        ? prepareInstanceHome(options.desktopService ? "server" : "launcher", true)
        : prepareInstanceHome("client", options.mode === "both")
    if (options.mode !== "server") guardStdio()
    const entry =
      options.mode === "server"
        ? options.desktopService
          ? import("./headless-server").then(({ runHeadlessServer }) => runHeadlessServer(options, home))
          : import("./server-only-launcher").then(({ runServerOnlyLauncher }) => runServerOnlyLauncher(options, home))
        : import("./application").then(({ runDesktop }) => runDesktop(options, home))
    void entry.catch(startupFailed)
  } catch (error) {
    startupFailed(error)
  }
}
