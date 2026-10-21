import { randomUUID } from "node:crypto"
import { mkdirSync } from "node:fs"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { app } from "electron"
import { Xdg } from "@novaclaw/core/util/xdg"
import { CHANNEL } from "./constants"
import { ensureDesktopProfile, resolveInstanceRoot, serviceInstancePaths } from "./instance-home-path"

const APP_NAMES = { dev: "NovaClaw Dev", beta: "NovaClaw Beta", prod: "NovaClaw" }
const APP_IDS = { dev: "app.novaclaw.desktop.dev", beta: "app.novaclaw.desktop.beta", prod: "app.novaclaw.desktop" }

export function prepareInstanceHome(role: "client" | "server" | "launcher" = "client", serverEnabled = false) {
  try {
    process.chdir(homedir())
  } catch {}
  if (!serverEnabled) process.env.NOVACLAW_DISABLE_EMBEDDED_WEB_UI = "true"
  const appId = app.isPackaged ? APP_IDS[CHANNEL] : APP_IDS.dev
  const testRoot = process.env.NOVACLAW_TEST_ONBOARDING === "1"
    ? join(homedir() || app.getPath("home"), ".local", "share", `novaclaw-onboarding-${randomUUID()}`)
    : undefined
  const selectedHome = Xdg.homeOverride(process.argv, process.env)
  const home = selectedHome ? resolve(selectedHome) : undefined
  if (home) process.env.NOVACLAW_HOME = home
  if (testRoot) {
    for (const directory of ["data", "config", "cache", "state", "desktop"])
      mkdirSync(join(testRoot, directory), { recursive: true })
    process.env.NOVACLAW_HOME = testRoot
    process.env.NOVACLAW_DB = ":memory:"
    process.env.XDG_DATA_HOME = join(testRoot, "data")
    process.env.XDG_CONFIG_HOME = join(testRoot, "config")
    process.env.XDG_CACHE_HOME = join(testRoot, "cache")
    process.env.XDG_STATE_HOME = join(testRoot, "state")
  }
  app.setName(app.isPackaged ? APP_NAMES[CHANNEL] : APP_NAMES.dev)
  app.setAppUserModelId(appId)
  const emergencyRoot = join(homedir() || app.getPath("home"), ".novaclaw-recovery")
  const selectedRoot =
    testRoot ?? resolveInstanceRoot(process.argv, process.env, homedir() || app.getPath("home"), emergencyRoot)
  const prepared = ensureDesktopProfile(
    selectedRoot,
    emergencyRoot,
    (directory) => mkdirSync(directory, { recursive: true }),
    role,
  )
  const { instanceRoot, profile } = prepared
  if ((!home && process.env.NOVACLAW_DEV_ISOLATED === "1") || prepared.relocated || selectedRoot === emergencyRoot)
    process.env.NOVACLAW_HOME = instanceRoot
  if (prepared.relocated)
    console.error(
      `[novaclaw] WARNING: the selected instance home could not hold the desktop profile; ` +
        `the complete instance is using ${instanceRoot} for this run.`,
    )
  app.setPath("userData", profile.userData)
  app.setPath("sessionData", profile.sessionData)
  return {
    onboardingTest: testRoot !== undefined,
    ...serviceInstancePaths(instanceRoot, process.argv, process.env, homedir() || app.getPath("home")),
    userDataPath: app.getPath("userData"),
  }
}
