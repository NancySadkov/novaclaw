import path from "node:path"
import { fileURLToPath } from "node:url"

import type { Configuration } from "electron-builder"

import { resolveChannel } from "@novaclaw/script/channel"
import { verifyStagedDht } from "./scripts/dht-packaging"
import { sanitizeBuildOutput } from "./scripts/sanitize-build-output"
import { verifyArchiveLayout } from "./scripts/archive-layout"
import { packagedResourcesDirectory, verifyStagedResources, type StagedResource } from "./scripts/staged-resources"

const packageDir = path.dirname(fileURLToPath(import.meta.url))
const rootDir = path.resolve(packageDir, "../..")

const channel = resolveChannel()

function serverDistributionName() {
  return `novaclaw-${process.platform === "win32" ? "windows" : process.platform}-${process.arch}`
}

async function verifyBeforePack() {
  const result = await verifyStagedDht({ channel, appRoot: rootDir })
  if (result === "absent")
    console.warn("DEVELOPMENT ONLY: packaging without the DHT sidecar; beta/prod builds refuse this degradation.")

  verifyStagedResources({
    resources: EXTRA_RESOURCES,
    channel,
    label: "staged resources",
    resolve: (entry) => path.resolve(packageDir, entry.from),
  })
}

function verifyAfterPack(appOutDir: string, electronPlatformName: string | undefined) {
  const platform = (electronPlatformName ?? process.platform) as NodeJS.Platform
  const resourcesDir = packagedResourcesDirectory(appOutDir, platform)
  verifyStagedResources({
    resources: EXTRA_RESOURCES,
    channel,
    platform,
    label: "packaged resources",
    resolve: (entry) => path.join(resourcesDir, entry.to),
  })
}

const APP_IDS = {
  dev: "app.novaclaw.desktop.dev",
  beta: "app.novaclaw.desktop.beta",
  prod: "app.novaclaw.desktop",
} as const

const PACMAN_DEPENDS = ["gtk3", "libnotify", "nss", "libxss", "libxtst", "xdg-utils", "at-spi2-core", "libsecret"]

const EXTRA_RESOURCES: readonly StagedResource[] = [
  {
    from: "resources/icons/",
    to: "icons/",
  },
  {
    from: "../host/build/",
    to: "host/",
  },
  {
    from: "../dht/build/",
    to: "dht/",
  },
  {
    from: "../watchdog/build/",
    to: "watchdog/",
  },
  {
    from: `../novaclaw/dist/${serverDistributionName()}/bin/`,
    to: "server/",
  },
  ...(process.platform === "win32"
    ? [
        {
          from: "resources/third-party/ripgrep/",
          to: "third-party/ripgrep/",
        },
        {
          from: "resources/third-party/w64devkit/",
          to: "third-party/w64devkit/",
        },
        {
          from: "resources/third-party/portable-git/",
          to: "third-party/portable-git/",
        },
        {
          from: "resources/third-party/imagemagick/",
          to: "third-party/imagemagick/",
        },
      ]
    : []),
]

const getBase = (appId: string): Configuration => ({
  beforePack: verifyBeforePack,
  afterPack: (context) => {
    verifyArchiveLayout(
      path.join(
        packagedResourcesDirectory(
          context.appOutDir,
          (context.electronPlatformName ?? process.platform) as NodeJS.Platform,
        ),
        "app.asar",
      ),
    )
    verifyAfterPack(context.appOutDir, context.electronPlatformName)
    return sanitizeBuildOutput(context.appOutDir)
  },
  artifactName: "novaclaw-desktop-${os}-${arch}.${ext}",
  directories: {
    output: "dist",
    buildResources: "resources",
  },
  extraMetadata: {
    desktopName: `${appId}.desktop`,
  },
  files: ["out/**/*", "resources/**/*", "!resources/third-party/**"],
  extraResources: [...EXTRA_RESOURCES],
  mac: {
    category: "public.app-category.developer-tools",
    icon: `resources/icons/icon.icns`,
    hardenedRuntime: true,
    gatekeeperAssess: false,
    entitlements: "resources/entitlements.plist",
    entitlementsInherit: "resources/entitlements.plist",
    notarize: true,
    target: ["dmg"],
  },
  dmg: {
    sign: true,
  },
  protocols: {
    name: "NovaClaw",
    schemes: ["novaclaw"],
  },
  fileAssociations: [{ ext: "nova", name: "NovaClaw Recipe", description: "NovaClaw recipe package", role: "Viewer" }],
  win: {
    icon: `resources/icons/icon.ico`,
    artifactName: "NovaClaw-${version}-windows-${arch}.${ext}",
    target: ["zip"],
  },
  nsis: {
    oneClick: true,
    perMachine: false,
    installerIcon: `resources/icons/icon.ico`,
    installerHeaderIcon: `resources/icons/icon.ico`,
  },
  linux: {
    icon: `resources/icons`,
    category: "Development",
    synopsis: "NovaClaw — a local-first AI agent OS",
    executableName: appId,
    desktop: {
      entry: {
        StartupWMClass: appId,
      },
    },
    target: ["AppImage", "deb", "rpm", "pacman"],
  },
})

function getConfig() {
  const appId = APP_IDS[channel]
  const base = getBase(appId)

  switch (channel) {
    case "dev": {
      return {
        ...base,
        appId,
        productName: "NovaClaw Dev",
        rpm: { packageName: "novaclaw-dev" },
        pacman: {
          packageName: "novaclaw-dev",
          compression: "zstd",
          artifactName: "novaclaw-dev-${version}-${arch}.pkg.tar.zst",
          depends: PACMAN_DEPENDS,
        },
      }
    }
    case "beta": {
      return {
        ...base,
        appId,
        productName: "NovaClaw Beta",
        protocols: { name: "NovaClaw Beta", schemes: ["novaclaw"] },
        rpm: { packageName: "novaclaw-beta" },
        pacman: {
          packageName: "novaclaw-beta",
          compression: "zstd",
          artifactName: "novaclaw-beta-${version}-${arch}.pkg.tar.zst",
          depends: PACMAN_DEPENDS,
        },
      }
    }
    case "prod": {
      return {
        ...base,
        appId,
        productName: "NovaClaw",
        protocols: { name: "NovaClaw", schemes: ["novaclaw"] },
        rpm: { packageName: "novaclaw" },
        pacman: {
          packageName: "novaclaw",
          compression: "zstd",
          artifactName: "novaclaw-${version}-${arch}.pkg.tar.zst",
          depends: PACMAN_DEPENDS,
        },
      }
    }
  }
}

export default getConfig()
