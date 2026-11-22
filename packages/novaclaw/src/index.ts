import yargs from "yargs"
import { hideBin } from "yargs/helpers"
import { UI } from "./cli/ui"
import { InstallationVersion } from "@novaclaw/core/installation/version"
import { FormatError } from "./cli/error"
import { EOL } from "os"
import { errorMessage } from "./util/error"
import { Heap } from "./cli/heap"
import { BootProfile } from "@novaclaw/core/observability/boot-profile"
import { Xdg } from "@novaclaw/core/util/xdg"
import {
  DeployCommand,
  AgentCommand,
  DbCommand,
  DebugCommand,
  ExportCommand,
  GenerateCommand,
  McpCommand,
  ModelsCommand,
  ProvidersCommand,
  RunCommand,
  ServeCommand,
  WebCommand,
} from "./cli/command-registry"

BootProfile.mark("cli:modules-loaded")

const args = hideBin(process.argv)

const workerMode = args[0] === "__session-worker"

if (workerMode)
  void import("./session-worker-node")
    .then((worker) => worker.workerDone)
    .then(
      () => process.exit(0),
      () => process.exit(1),
    )

function show(out: string) {
  const text = out.trimStart()
  if (!text.startsWith("nova-cli ")) {
    process.stderr.write(UI.logo() + EOL + EOL)
    process.stderr.write(text + EOL)
    return
  }
  process.stderr.write(out)
}

async function runCli() {
  const cli = yargs(args)
    .parserConfiguration({ "populate--": true })
    .scriptName("nova-cli")
    .wrap(100)
    .help("help", "show help")
    .alias("help", "h")
    .version("version", "show version number", InstallationVersion)
    .alias("version", "v")
    .option("print-logs", {
      describe: "print logs to stderr",
      type: "boolean",
    })
    .option("log-level", {
      describe: "log level",
      type: "string",
      choices: ["DEBUG", "INFO", "WARN", "ERROR"],
    })
    .option("pure", {
      describe: "run without external plugins",
      type: "boolean",
    })
    // Declared so `--strict()` accepts it and `--help` documents it. The VALUE is read straight from
    // argv by the path resolver (core `util/xdg.ts`), not from here: directories can be resolved before
    // yargs has parsed anything, so routing this through the parser would reintroduce an ordering bug.
    .option("home", {
      describe: "instance home directory — config, data, state and cache all live here (NOVACLAW_HOME)",
      type: "string",
    })
    .middleware(async (opts) => {
      BootProfile.mark("cli:args-parsed")
      if (opts.printLogs) process.env.NOVACLAW_PRINT_LOGS = "1"
      if (opts.logLevel) process.env.NOVACLAW_LOG_LEVEL = opts.logLevel
      Xdg.pinHome(process.argv, process.env)
      if (opts.pure) {
        process.env.NOVACLAW_PURE = "1"
      }

      Heap.start()

      process.env.AGENT = "1"
      process.env.NOVACLAW = "1"
      process.env.NOVACLAW_PID = String(process.pid)
    })
    .usage("")
    .completion("completion", "generate shell completion script")
    .command(McpCommand)
    .command(DeployCommand)
    .command(RunCommand)
    .command(GenerateCommand)
    .command(DebugCommand)
    .command(ProvidersCommand)
    .command(AgentCommand)
    .command(ServeCommand)
    .command(WebCommand)
    .command(ModelsCommand)
    .command(ExportCommand)
    .command(DbCommand)
    .fail((msg, err) => {
      if (
        msg?.startsWith("Unknown argument") ||
        msg?.startsWith("Not enough non-option arguments") ||
        msg?.startsWith("Invalid values:")
      ) {
        if (err) throw err
        cli.showHelp(show)
      }
      if (err) throw err
      process.exit(1)
    })
    .strict()

  try {
    const helpFlag = args.includes("-h") || args.includes("--help")
    const commandWord = args.find((arg) => !arg.startsWith("-"))
    if (helpFlag && commandWord === undefined) {
      show(await cli.getHelp())
    } else if (helpFlag) {
      await cli.parseAsync(args, (err: Error | undefined, _argv: unknown, out: string) => {
        if (err) throw err
        if (out) show(out)
      })
    } else {
      await cli.parseAsync()
    }
  } catch (e) {
    const formatted = FormatError(e)
    if (formatted) UI.error(formatted)
    if (formatted === undefined) {
      UI.error("Unexpected error" + EOL)
      process.stderr.write(errorMessage(e) + EOL)
    }
    if (!process.exitCode) process.exitCode = 1
  } finally {
    process.exit()
  }
}

if (!workerMode) void runCli()
