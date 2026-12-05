#!/usr/bin/env bun

import { $ } from "bun"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "path"
import { fileURLToPath } from "url"

import { killTree } from "@novaclaw/core/util/kill-tree"
import { dhtExecutableName } from "../../dht/protocol"

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const dir = path.resolve(__dirname, "..")

process.chdir(dir)

const prepareBundle = process.argv.includes("--prepare-bundle")
const compileBundle = process.argv.includes("--compile-bundle")
if (prepareBundle === compileBundle || !process.env.NOVACLAW_SERVER_BUILD_DIR)
  throw new Error("Run script/build-server.bat to build the standalone server")
const bundleDirectory = path.resolve(process.env.NOVACLAW_SERVER_BUILD_DIR)
const scratchDirectory = path.resolve(dir, "../../tmp")
if (!bundleDirectory.startsWith(scratchDirectory + path.sep)) throw new Error("Unexpected server build directory")
const generated = prepareBundle ? await import("./generate.ts") : undefined

import { Script } from "@novaclaw/script"
import pkg from "../package.json"

const singleFlag = process.argv.includes("--single")
const baselineFlag = process.argv.includes("--baseline")
const skipInstall = process.argv.includes("--skip-install")
const sourcemapsFlag = process.argv.includes("--sourcemaps")
const skipEmbedWebUi = process.argv.includes("--skip-embed-web-ui")
const reuseWebUi = process.argv.includes("--reuse-web-ui")
const verifyArtifacts = process.argv.includes("--verify")

const createWebUIResourceMap = async () => {
  console.log(`Preparing Web UI resources`)
  const appDir = path.join(import.meta.dirname, "../../app")
  const dist = path.join(appDir, "dist")
  if (!reuseWebUi) await $`NOVACLAW_CHANNEL=${Script.channel} bun --smol run --cwd ${appDir} build`
  if (!existsSync(path.join(dist, "index.html"))) throw new Error("The embedded Web UI has not been built")
  const files = (await Array.fromAsync(new Bun.Glob("**/*").scan({ cwd: dist })))
    .map((file) => file.replaceAll("\\", "/"))
    .filter((file) => !file.endsWith(".map"))
    .sort()
  const imports = files.map((file, i) => {
    const spec = path.relative(dir, path.join(dist, file)).replaceAll("\\", "/")
    return `import file_${i} from ${JSON.stringify(spec.startsWith(".") ? spec : `./${spec}`)} with { type: "file" };`
  })
  const entries = files.map((file, i) => `  ${JSON.stringify(file)}: file_${i},`)
  return [
    `// Import all files as file_$i with type: "file"`,
    ...imports,
    `// Export with original mappings`,
    `export default {`,
    ...entries,
    `}`,
  ].join("\n")
}

const embeddedFileMap = !prepareBundle || skipEmbedWebUi ? null : await createWebUIResourceMap()

const allTargets: {
  os: string
  arch: "arm64" | "x64"
  abi?: "musl"
  avx2?: false
}[] = [
  {
    os: "linux",
    arch: "arm64",
  },
  {
    os: "linux",
    arch: "x64",
  },
  {
    os: "linux",
    arch: "x64",
    avx2: false,
  },
  {
    os: "linux",
    arch: "arm64",
    abi: "musl",
  },
  {
    os: "linux",
    arch: "x64",
    abi: "musl",
  },
  {
    os: "linux",
    arch: "x64",
    abi: "musl",
    avx2: false,
  },
  {
    os: "darwin",
    arch: "arm64",
  },
  {
    os: "darwin",
    arch: "x64",
  },
  {
    os: "darwin",
    arch: "x64",
    avx2: false,
  },
  {
    os: "win32",
    arch: "arm64",
  },
  {
    os: "win32",
    arch: "x64",
  },
  {
    os: "win32",
    arch: "x64",
    avx2: false,
  },
]

const targetFlag = process.argv.includes("--target") ? process.argv[process.argv.indexOf("--target") + 1] : undefined
const targets = targetFlag !== undefined
  ? allTargets.filter((item) => `${item.os === "win32" ? "windows" : item.os}-${item.arch}` === targetFlag && item.abi === undefined && item.avx2 !== false)
  : singleFlag
  ? allTargets.filter((item) => {
      if (item.os !== process.platform || item.arch !== process.arch) {
        return false
      }

      if (item.avx2 === false) {
        return baselineFlag
      }

      if (item.abi !== undefined) {
        return false
      }

      return true
    })
  : allTargets

const fetchSmoke = (url: string) => fetch(url, { signal: AbortSignal.timeout(10_000) })

const waitForServer = async (url: string, attempts = 100): Promise<void> => {
  const response = await fetchSmoke(`${url}/api/health`).catch(() => undefined)
  if (response?.ok && (await response.text()) === '{"healthy":true}') return
  if (attempts === 1) throw new Error(`Compiled server did not become healthy at ${url}`)
  await Bun.sleep(100)
  return waitForServer(url, attempts - 1)
}

async function smokeServer(binaryPath: string, expectEmbeddedUI: boolean) {
  const probe = Bun.serve({ port: 0, fetch: () => new Response() })
  const port = probe.port
  probe.stop(true)
  const home = mkdtempSync(path.join(tmpdir(), "novaclaw-build-smoke-"))
  const server = Bun.spawn([binaryPath, "serve", "--no-supervise", "--port", String(port)], {
    env: {
      ...process.env,
      NOVACLAW_HOME: home,
      NOVACLAW_OFFLINE: "1",
      NODE_PATH: path.resolve(dir, "../desktop/node_modules"),
    },
    stdout: "ignore",
    stderr: "ignore",
  })
  server.unref()
  const url = `http://127.0.0.1:${port}`
  try {
    await waitForServer(url)
    const html = await fetchSmoke(url).then((response) => response.text())
    const title = expectEmbeddedUI ? "<title>NovaClaw</title>" : "<title>NovaClaw API</title>"
    if (!html.includes(title))
      throw new Error(
        expectEmbeddedUI
          ? "Compiled server did not serve the embedded UI"
          : "Compiled server did not serve the API landing page",
      )
    console.log(`Note: no KB engine copy is staged into ${path.dirname(binaryPath)}; RAG is resolved via NODE_PATH.`)
  } finally {
    await killTree(server.pid).catch(() => undefined)
    for (let attempt = 0; attempt < 20; attempt++) {
      try {
        rmSync(home, { recursive: true, force: true })
        break
      } catch {
        await Bun.sleep(250)
      }
    }
  }
}

if (prepareBundle)
  await $`rm -rf dist`.catch((error) => {
    console.warn(`WARNING: could not fully clean dist/ — ${error?.stderr?.toString().trim() || error}`)
    console.warn(`Continuing: build outputs are overwritten by name, but stale files may remain.`)
  })

const binaries: Record<string, string> = {}
if (prepareBundle && !skipInstall) {
  await $`bun install --os="*" --cpu="*" @ff-labs/fff-bun@${pkg.dependencies["@ff-labs/fff-bun"]}`
}

const hostLibrary = `host.${process.platform === "win32" ? "dll" : process.platform === "darwin" ? "dylib" : "so"}`
const hostBuilt = path.resolve(dir, "../host/build", hostLibrary)
if (prepareBundle)
  await import("../../host/build").catch((error) => {
    console.warn(`WARNING: could not build the host module — ${error?.stderr?.toString().trim() || error}`)
  })

const dhtBinary = dhtExecutableName()
const dhtBuilt = path.resolve(dir, "../dht/build", dhtBinary)
if (prepareBundle)
  await (await import("../../dht/build")).buildDht({ development: false }).catch((error) => {
    console.warn(`WARNING: could not build the DHT sidecar — ${error?.stderr?.toString().trim() || error}`)
  })
function makeWindowsSubsystemGui(executable: string) {
  const bytes = readFileSync(executable)
  const optionalHeader = bytes.readInt32LE(0x3c) + 24
  const subsystemOffset = optionalHeader + 68
  const subsystem = bytes.readUInt16LE(subsystemOffset)
  if (subsystem === 2) return
  if (subsystem !== 3)
    throw new Error(`${executable}: unexpected PE subsystem ${subsystem}; refusing to guess at its layout`)
  bytes.writeUInt16LE(2, subsystemOffset)
  writeFileSync(executable, bytes)
  const written = readFileSync(executable).readUInt16LE(subsystemOffset)
  if (written !== 2) throw new Error(`${executable}: subsystem is ${written} after patching, expected 2`)
}

const targetName = (item: (typeof allTargets)[number]) =>
  [
    pkg.name,
    item.os === "win32" ? "windows" : item.os,
    item.arch,
    item.avx2 === false ? "baseline" : undefined,
    item.abi === undefined ? undefined : item.abi,
  ]
    .filter(Boolean)
    .join("-")
if (prepareBundle) {
  mkdirSync(bundleDirectory, { recursive: true })
  await Bun.write(
    path.join(bundleDirectory, "plan.json"),
    JSON.stringify(
      targets.map((item) => ({
        root: dir,
        output: path.join(bundleDirectory, targetName(item), "server.mjs"),
        launcher: path.join(bundleDirectory, targetName(item), "launcher.ts"),
        embeddedFileMap,
        sourcemaps: sourcemapsFlag,
        define: {
          FFF_LIBC: JSON.stringify(item.abi === "musl" ? "musl" : "gnu"),
          "process.platform": JSON.stringify(item.os),
          "process.arch": JSON.stringify(item.arch),
          NOVACLAW_MODELS_DEV: JSON.stringify(generated!.modelsData),
          NOVACLAW_CHANNEL: `'${Script.channel}'`,
          NOVACLAW_LIBC: JSON.stringify(item.os === "linux" ? (item.abi ?? "glibc") : ""),
          NOVACLAW_STANDALONE_BINARY: "true",
        },
      })),
    ),
  )
  process.exit(0)
}

for (const item of targets) {
  const name = targetName(item)
  console.log(`building ${name}`)
  await $`mkdir -p dist/${name}/bin`

  const result = await Bun.build({
    conditions: ["bun", "node"],
    tsconfig: "./tsconfig.json",
    external: ["node-gyp"],
    format: "esm",
    minify: false,
    sourcemap: sourcemapsFlag ? "linked" : "none",
    splitting: false,
    compile: {
      autoloadBunfig: false,
      autoloadDotenv: false,
      autoloadTsconfig: true,
      autoloadPackageJson: true,
      target: name.replace(pkg.name, "bun") as any,
      outfile: `dist/${name}/bin/novaclaw`,
      execArgv: [`--user-agent=novaclaw/${Script.version}`, "--use-system-ca", "--"],
      windows:
        item.os === "win32"
          ? {
              icon: path.resolve(dir, `../desktop/icons/${Script.channel}/icon.ico`),
              title: "NovaClaw",
              publisher: "Nancy Sadkov",
              version: Script.version,
              description: "NovaClaw — a local-first AI agent OS",
              copyright: `© 2025-2026 Nancy Sadkov`,
            }
          : {},
    },
    entrypoints: [path.join(bundleDirectory, name, "launcher.ts")],
  })
  if (!result.success) throw new AggregateError(result.logs, `Could not compile ${name}`)
  cpSync(path.join(bundleDirectory, name, "server.mjs"), `dist/${name}/bin/server.mjs`)
  cpSync(path.join(bundleDirectory, name, "assets"), `dist/${name}/bin/assets`, { recursive: true })

  if (item.os === "win32") makeWindowsSubsystemGui(`dist/${name}/bin/novaclaw.exe`)

  if (item.os === process.platform && item.arch === process.arch && existsSync(hostBuilt)) {
    await Bun.write(`dist/${name}/bin/${hostLibrary}`, Bun.file(hostBuilt))
  } else {
    console.warn(`WARNING: ${name} ships NO host library (${hostLibrary}) — file watching is off in it.`)
  }

  if (item.os === process.platform && item.arch === process.arch && existsSync(dhtBuilt)) {
    await Bun.write(`dist/${name}/bin/${dhtBinary}`, Bun.file(dhtBuilt))
  } else {
    console.warn(`WARNING: ${name} ships NO DHT sidecar (${dhtBinary}) — it discovers by LAN and typed addresses only.`)
  }

  if (verifyArtifacts && item.os === process.platform && item.arch === process.arch && !item.abi) {
    const binaryPath = `dist/${name}/bin/novaclaw`
    console.log(`Running smoke test: ${binaryPath} --version`)
    try {
      const versionOutput = await $`${binaryPath} --version`.text()
      console.log(`Smoke test passed: ${versionOutput.trim()}`)
      console.log(`Running server smoke test: ${binaryPath} serve`)
      await smokeServer(binaryPath, !skipEmbedWebUi)
      console.log(`Server smoke test passed`)
    } catch (e) {
      console.error(`Smoke test failed for ${name}:`, e)
      process.exit(1)
    }
  }

  await Bun.file(`dist/${name}/package.json`).write(
    JSON.stringify(
      {
        name,
        version: Script.version,
        preferUnplugged: true,
        os: [item.os],
        cpu: [item.arch],
        ...(item.abi ? { libc: [item.abi] } : {}),
      },
      null,
      2,
    ),
  )
  binaries[name] = Script.version
}

function sevenZipArgv(outFile: string): string[] {
  const sevenZip = ["7z", "7za", "7zr"].map((exe) => Bun.which(exe)).find((found) => found)
  if (sevenZip) return [sevenZip, "a", "-mx=9", "-y", outFile, "."]

  const tar = Bun.which("bsdtar") ?? Bun.which("tar")
  const banner = tar ? Bun.spawnSync([tar, "--version"]).stdout.toString() : ""
  if (tar && banner.includes("bsdtar"))
    return [tar, "-a", "-c", "--options", "7zip:compression=lzma2", "-f", outFile, "."]

  throw new Error(
    `cannot write ${outFile}: no 7-Zip (7z/7za/7zr) and no bsdtar on PATH` +
      (tar ? ` — ${tar} is ${banner.split("\n")[0] || "not bsdtar"}, which has no 7z writer` : ""),
  )
}

if (Script.release) {
  for (const key of Object.keys(binaries)) {
    if (key.includes("linux")) {
      await $`tar -czf ../../${key}.tar.gz *`.cwd(`dist/${key}/bin`)
    } else {
      rmSync(`dist/${key}.7z`, { force: true })
      const argv = sevenZipArgv(`../../${key}.7z`)
      const result = Bun.spawnSync(argv, { cwd: `dist/${key}/bin`, stdout: "inherit", stderr: "inherit" })
      if (result.exitCode !== 0) throw new Error(`${argv[0]} exited ${result.exitCode} archiving ${key}`)
    }
  }
  await $`gh release upload v${Script.version} ./dist/*.7z ./dist/*.tar.gz --clobber --repo ${process.env.GH_REPO}`
}

const withoutBundledTools = targets
  .map((item) => targetName(item))
  .filter(
    (name) =>
      !existsSync(path.join("dist", name, "third-party")) && !existsSync(path.join("dist", name, "bin", "third-party")),
  )
if (withoutBundledTools.length > 0)
  console.log(
    `NOTE: no third-party/ beside ${withoutBundledTools.join(", ")} — a server built here will boot, serve ` +
      `and recover sessions, then FAIL to spawn a worker ("bundled Git and Bash are missing"). Stage ` +
      `packages/desktop/resources/third-party as dist/<target>/third-party, or use build-release.bat, for ` +
      `a server that can actually run an officer.`,
  )

if (!verifyArtifacts)
  console.log(
    "NOTE: artifacts were NOT booted (compile + pack only). " +
      "Pass --verify, or run `bun run verify:sidecar`, before treating them as release-ready.",
  )

rmSync(bundleDirectory, { recursive: true, force: true })
export { binaries }
