
export const DOCUMENTED_FLAGS: ReadonlySet<string> = new Set(["--full", "--help", "-h"])

export const ACCEPTED_INERT_FLAGS: ReadonlySet<string> = new Set(["--force"])

export const FLAGS: ReadonlySet<string> = new Set([...DOCUMENTED_FLAGS, ...ACCEPTED_INERT_FLAGS])

export const ONLY_PREFIX = "--only="

export const isOnly = (argument: string): boolean => argument.startsWith(ONLY_PREFIX)

export const isFull = (argv: readonly string[]): boolean => argv.includes("--full")

export const isHelp = (argv: readonly string[]): boolean => argv.includes("--help") || argv.includes("-h")

export const unrecognizedArguments = (argv: readonly string[]): string[] =>
  argv.filter((argument) => !FLAGS.has(argument) && !isOnly(argument))

export const only = (argv: readonly string[]): string | undefined => {
  const named = argv.find(isOnly)?.slice(ONLY_PREFIX.length)
  return named === undefined || named.length === 0 ? undefined : named
}

export const USAGE: string = [
  "Usage: bun run test [--only=<unit>] [--full]",
  "",
  "  (no flag)        the fast tier — every unit. The loop's default.",
  "  --only=<unit>    one unit: core, llm, schema, app:unit, novaclaw, typecheck, …",
  "                   --only=typecheck is the 19 checks (~1 min) and is what a push needs.",
  "                   Every run also runs the guards: tests that read outside their own",
  "                   package, found by script/lib/package-escape.ts and run as guards:<pkg>.",
  "  --full           the RELEASE tier (16-25 min). Off the development loop by owner",
  "                   directive: a release cut, or a failure you cannot explain from the diff.",
  "",
  "  --help           this text.",
  "",
  "Anything else is refused rather than ignored — an unrecognized flag would otherwise run the",
  "whole suite instead of the one unit you asked for.",
].join("\n")

export const refusal = (unrecognized: readonly string[]): string =>
  `\n\x1b[31mUnrecognized argument${unrecognized.length > 1 ? "s" : ""}: ` +
  `${unrecognized.join(" ")}\x1b[0m\n\n` +
  `Refusing to start: an ignored flag would silently run the WHOLE suite rather than the unit\n` +
  `you asked for. If you meant one unit, the form is \`--only=<unit>\` — with an equals sign.\n\n` +
  `${USAGE}\n`
