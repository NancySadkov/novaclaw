import { expect, test } from "bun:test"
import { readFileSync, readdirSync } from "node:fs"
import { stripComments } from "@novaclaw/core/test/source-scan"
const read = (file: string) => stripComments(readFileSync(new URL(file, import.meta.url), "utf8"))
const entry = read("./index.ts")
const application = read("./application.ts")

test("the desktop entry composes the application without mutable lifecycle state", () => {
  expect(entry).toContain('import("./application")')
  expect(entry).toContain("runDesktop(options, home)")
  expect(entry).toContain('import("./headless-server")')
  expect(entry).toContain('import("./server-only-launcher")')
  expect(entry).not.toMatch(/\b(?:let|var)\b/)
  expect(entry).not.toContain("superviseLocalServer")
})
test("the adapter delegates boot, window ordering and initialization to the tested lifecycle", () => {
  expect(application).toContain("createDesktopLifecycle({")
  expect(application).toContain("await lifecycle.run()")
  expect(application).toContain("openWindow: window.open")
  expect(application).toContain("awaitInitialization: lifecycle.awaitInitialization")
  expect(application).toContain("instances: []")
})
test("quit, relaunch, signals and recovery reach the same lifecycle deadline", () => {
  expect(application).toMatch(/lifecycle\s*\.quit\(\)\s*\.then/)
  expect(application).toMatch(/before-quit[\s\S]{0,120}preventDefault\(\)/)
  expect(application).toContain('for (const signal of ["SIGINT", "SIGTERM"]')
  expect(read("./boot-recovery-host.ts")).toContain("offerBootRecovery(failure, quit)")
  expect(read("./boot-recovery-host.ts")).not.toMatch(/app\.(?:exit|relaunch)\(/)
})
test("the desktop owns a reconnecting watchdog service and the headless process owns its sidecar", () => {
  expect(application).toContain("createDesktopService(home, options.server)")
  expect(read("./desktop-service.ts")).toContain('"--server-only", "--desktop-service"')
  expect(read("./headless-server.ts")).toContain("prepareLocalEnvironment(logger)")
  expect(read("./headless-server.ts")).toContain("superviseLocalServer(")
  expect(read("./headless-server.ts")).toContain("serveControl(service, () => stop(0, true))")
  expect(application).toContain("subscribeSupervisorState: local.subscribe")
})
test("a build that stages the standalone server prefers it, and keeps the Electron sidecar as fallback", () => {
  expect(application).toContain('await import("./standalone-server")')
  expect(application).toMatch(
    /bundledServerBinary\(\) !== undefined[\s\S]{0,120}createStandaloneServer\(home, options\.server\)/,
  )
  expect(application).toMatch(
    /createStandaloneServer\(home, options\.server\)[\s\S]{0,200}createDesktopService\(home, options\.server\)/,
  )
})
test("desktop has no maintenance scheduler", () => {
  expect(application).not.toMatch(/(?:checkForUpdates|downloadUpdate|setInterval)\(/)
})
test("the profile folder is pinned in the entry itself, before anything is loaded later", () => {
  expect(entry).toMatch(/^import \{ prepareInstanceHome \} from "\.\/instance-home"$/m)
  const launch = entry.slice(entry.indexOf("const options = invocation.options"))
  const pinned = launch.indexOf("prepareInstanceHome(")
  expect(pinned).toBeGreaterThan(-1)
  expect(launch.indexOf("import(")).toBeGreaterThan(pinned)
  expect(launch.slice(0, pinned)).not.toMatch(/\bawait\b|\.then\(|setTimeout|whenReady/)
  expect(entry).not.toMatch(/\bawait\b/)
  expect(entry).toContain('prepareInstanceHome(options.desktopService ? "server" : "launcher", true)')
  expect(entry).toContain('prepareInstanceHome("client", options.mode === "both")')
})
test("only the entry pins the profile; every start path is handed the prepared home", () => {
  const sources = readdirSync(new URL(".", import.meta.url)).filter(
    (name) => /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name),
  )
  expect(sources.length).toBeGreaterThan(20)
  const callers = sources.filter((name) => /\bprepareInstanceHome\(/.test(read(`./${name}`)))
  expect(callers.sort()).toEqual(["index.ts", "instance-home.ts"])
  const setters = sources.filter((name) => /\.setPath\(/.test(read(`./${name}`)))
  expect(setters).toEqual(["instance-home.ts"])
  for (const [file, start] of [
    ["./application.ts", "runDesktop"],
    ["./headless-server.ts", "runHeadlessServer"],
    ["./server-only-launcher.ts", "runServerOnlyLauncher"],
  ] as const) {
    expect(read(file)).toContain(`export async function ${start}(options: DesktopLaunchOptions, home: InstanceHome)`)
    expect(entry).toContain(`${start}(options, home)`)
  }
})
