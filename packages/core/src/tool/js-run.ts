import spawn from "cross-spawn"
import type { ChildProcess } from "node:child_process"
import { OwnedProcesses } from "../util/owned-processes"
// @ts-ignore — the subpath has no type declaration; `with { type: "text" }` yields a string.
import decimalSource from "decimal.js/decimal.js" with { type: "text" }
import { AgentJail } from "../agent-jail"


export const JS_TIMEOUT_MS = 5000
const MAX_OUTPUT_CHARS = 10_000
const MAX_LOG_LINES = 1_000
export const BOOT_TIMEOUT_MS = 3_000
export const HARD_KILL_GRACE_MS = 8_000
export const HARD_KILL_GRACE_FLOOR_MS = BOOT_TIMEOUT_MS + 500

export function resolveHardKillGraceMs(requested?: number): number {
  if (requested === undefined) return HARD_KILL_GRACE_MS
  return Math.max(requested, HARD_KILL_GRACE_FLOOR_MS)
}
const MAX_CHILD_OUTPUT_BYTES = 32 * 1024 * 1024

const DECIMAL_SOURCE: string = decimalSource as unknown as string

export type JsRun =
  | { readonly ok: true; readonly result: string; readonly logs: readonly string[] }
  | { readonly ok: false; readonly error: string; readonly timedOut: boolean; readonly logs: readonly string[] }

export interface JsFiles {
  readonly directory: string
  readonly full: boolean
  readonly roots: readonly string[]
  readonly doors: readonly string[]
}

export const MAX_FILE_BYTES = 32 * 1024 * 1024

export interface JsRunOptions {
  readonly files?: JsFiles
  readonly timeoutMs?: number
  readonly env?: Record<string, string>
  readonly signal?: AbortSignal
  readonly hardKillGraceMs?: number
}

export function formatValue(value: unknown): string {
  if (value === undefined) return "undefined"
  if (value === null) return "null"
  if (typeof value === "bigint") return `${value}n`
  if (typeof value === "string") return value
  if (typeof value === "number" || typeof value === "boolean") return String(value)
  if (typeof value === "symbol") return value.toString()
  if (typeof value === "function") return `[Function: ${value.name || "anonymous"}]`
  if (isDecimalLike(value)) return String(value)
  if (value instanceof Error) return `${value.name}: ${value.message}`
  try {
    return JSON.stringify(value, (_key, v) => (typeof v === "bigint" ? `${v}n` : v), 2) ?? String(value)
  } catch {
    return String(value)
  }
}

const isDecimalLike = (value: unknown): boolean => {
  if (typeof value !== "object" || value === null) return false
  const candidate = value as { toFixed?: unknown; toSignificantDigits?: unknown }
  return typeof candidate.toFixed === "function" && typeof candidate.toSignificantDigits === "function"
}

const clamp = (text: string) =>
  text.length > MAX_OUTPUT_CHARS ? `${text.slice(0, MAX_OUTPUT_CHARS)}… [truncated, ${text.length} chars]` : text

const GUEST_BOOTSTRAP = `(function () {
  "use strict";
  var _JSON = JSON, _Object = Object, _Array = Array, _Date = Date, _RegExp = RegExp;
  var _Map = Map, _Set = Set, _String = String, _Error = Error;
  var MAX_LOG_LINES = ${MAX_LOG_LINES};
  var MAX_OUTPUT_CHARS = ${MAX_OUTPUT_CHARS};
  var D = typeof Decimal === "function" ? Decimal : null;
  var logs = [];

  function clamp(text) {
    return text.length > MAX_OUTPUT_CHARS
      ? text.slice(0, MAX_OUTPUT_CHARS) + "… [truncated, " + text.length + " chars]"
      : text;
  }

  function formatValue(value) {
    if (value === undefined) return "undefined";
    if (value === null) return "null";
    var kind = typeof value;
    if (kind === "bigint") return value + "n";
    if (kind === "string") return value;
    if (kind === "number" || kind === "boolean") return _String(value);
    if (kind === "symbol") return value.toString();
    if (kind === "function") return "[Function: " + (value.name || "anonymous") + "]";
    if (D !== null && value instanceof D) return value.toString();
    if (value instanceof _Error) return value.name + ": " + value.message;
    try {
      var json = _JSON.stringify(value, function (key, entry) {
        return typeof entry === "bigint" ? entry + "n" : entry;
      }, 2);
      return json === undefined ? _String(value) : json;
    } catch (error) {
      return _String(value);
    }
  }

  function formatThrown(thrown) {
    if (thrown instanceof _Error) {
      var name = "Error";
      var message = "";
      try { name = _String(thrown.name); } catch (error) {}
      try { message = _String(thrown.message); } catch (error) {}
      return name + ": " + message;
    }
    try { return formatValue(thrown); } catch (error) { return "the thrown value could not be rendered"; }
  }

  function record() {
    if (logs.length >= MAX_LOG_LINES) return;
    var parts = [];
    for (var i = 0; i < arguments.length; i++) parts.push(formatValue(arguments[i]));
    logs.push(clamp(parts.join(" ")));
  }
  // Replaces the context's built-in console, which would otherwise write to the CHILD's stdout and
  // corrupt the result protocol.
  globalThis.console = { log: record, info: record, warn: record, error: record, debug: record };

  // A bare realm has no structuredClone (it is a host global, not an ECMAScript intrinsic), and the
  // host one was a leak vector. Guest-realm replacement covering the structured-clone shapes a
  // calculator meets; cycles preserved, functions and symbols rejected as the real one rejects them.
  function cloneValue(value, seen) {
    if (value === null || typeof value !== "object") {
      if (typeof value === "function") throw new _Error("structuredClone: a function could not be cloned");
      if (typeof value === "symbol") throw new _Error("structuredClone: a symbol could not be cloned");
      return value;
    }
    if (seen.has(value)) return seen.get(value);
    var out;
    if (value instanceof _Date) { out = new _Date(value.getTime()); seen.set(value, out); return out; }
    if (value instanceof _RegExp) { out = new _RegExp(value.source, value.flags); seen.set(value, out); return out; }
    if (_Array.isArray(value)) {
      out = []; seen.set(value, out);
      for (var i = 0; i < value.length; i++) out[i] = cloneValue(value[i], seen);
      return out;
    }
    if (value instanceof _Map) {
      out = new _Map(); seen.set(value, out);
      value.forEach(function (entry, key) { out.set(cloneValue(key, seen), cloneValue(entry, seen)); });
      return out;
    }
    if (value instanceof _Set) {
      out = new _Set(); seen.set(value, out);
      value.forEach(function (entry) { out.add(cloneValue(entry, seen)); });
      return out;
    }
    out = {}; seen.set(value, out);
    var keys = _Object.keys(value);
    for (var k = 0; k < keys.length; k++) out[keys[k]] = cloneValue(value[keys[k]], seen);
    return out;
  }
  globalThis.structuredClone = function (value) { return cloneValue(value, new _Map()); };

  var NO_MODULE = "require here loads only fs and .json files from the folders you may use. " +
    "For other modules, the network or processes, run python or node through the shell.";
  globalThis.require = function () { throw new _Error(NO_MODULE); };

  function openFiles(host) {
    function call(op, target, data) {
      var answer = _JSON.parse(host(op, _String(target), data === undefined ? undefined : _String(data)));
      if (answer.error !== undefined) throw new _Error(answer.error);
      return answer.ok;
    }
    var files = {
      readFileSync: function (target) { return call("read", target); },
      writeFileSync: function (target, data) { call("write", target, data); },
      appendFileSync: function (target, data) { call("append", target, data); },
      existsSync: function (target) { return call("exists", target); },
      readdirSync: function (target) { return call("list", target === undefined ? "." : target); },
      mkdirSync: function (target) { call("mkdir", target); },
    };
    globalThis.fs = files;
    globalThis.require = function (name) {
      var wanted = _String(name);
      if (wanted === "fs" || wanted === "node:fs") return files;
      if (/\.json$/i.test(wanted)) return _JSON.parse(call("read", wanted));
      throw new _Error(NO_MODULE);
    };
  }

  return {
    openFiles: openFiles,
    format: function (value) { return clamp(formatValue(value)); },
    formatThrown: function (thrown) { return clamp(formatThrown(thrown)); },
    logsJson: function () { return _JSON.stringify(logs); },
  };
})()`

const CHILD_PROGRAM = `"use strict";
var vm = require("node:vm");
var fs = require("node:fs");
function emit(payload) {
  try {
    var bytes = Buffer.from(JSON.stringify(payload), "utf8");
    var offset = 0;
    while (offset < bytes.length) {
      try { offset += fs.writeSync(1, bytes, offset, bytes.length - offset); }
      catch (error) { if (error && (error.code === "EAGAIN" || error.code === "EINTR")) continue; throw error; }
    }
  } catch (error) {}
}
function fail(message) { emit({ ok: false, timedOut: false, error: message, logs: [] }); process.exit(0); }
var input;
try { input = JSON.parse(fs.readFileSync(0, "utf8")); }
catch (error) { fail("js sandbox: the evaluation request could not be read"); }
var path = require("node:path");
function canonical(value) {
  var absolute = path.resolve(value);
  var anchor = absolute;
  var trailing = [];
  for (;;) {
    try {
      var root = fs.realpathSync.native(anchor);
      return trailing.length === 0 ? root : path.join.apply(path, [root].concat(trailing.reverse()));
    } catch (error) {
      if (!error || (error.code !== "ENOENT" && error.code !== "ENOTDIR")) throw error;
    }
    var parent = path.dirname(anchor);
    if (parent === anchor) return absolute;
    trailing.push(path.basename(anchor));
    anchor = parent;
  }
}
function contains(parent, child) {
  var between = path.relative(parent, child);
  return between === "" || (!path.isAbsolute(between) && between !== ".." && between.indexOf(".." + path.sep) !== 0);
}
function inside(roots, subject) {
  return roots.some(function (root) { return contains(canonical(root), subject); });
}
function present(subject) {
  try { fs.statSync(subject); return true; }
  catch (error) { if (error && (error.code === "ENOENT" || error.code === "ENOTDIR")) return false; throw error; }
}
function ensureFolder(folder) {
  if (present(folder)) return;
  var parent = path.dirname(folder);
  if (parent !== folder) ensureFolder(parent);
  try { fs.mkdirSync(folder); } catch (error) { if (!error || error.code !== "EEXIST") throw error; }
}
function hostFiles(op, target, data) {
  try {
    var files = input.files;
    var writing = op === "write" || op === "append" || op === "mkdir";
    var subject = canonical(path.resolve(files.directory, target));
    if (writing && inside(files.doors, subject))
      throw new Error("Not allowed: " + subject + " holds plugins, and nothing may be written there");
    if (!files.full && !inside(files.roots, subject))
      throw new Error("Not allowed: " + subject + " is outside the folders you may " + (writing ? "change" : "read") +
        " (" + files.roots.join(", ") + ")");
    if (op === "read") {
      if (fs.statSync(subject).size > input.maxFileBytes) throw new Error(subject + " is larger than " + input.maxFileBytes + " bytes");
      return JSON.stringify({ ok: fs.readFileSync(subject, "utf8") });
    }
    if (op === "exists") return JSON.stringify({ ok: present(subject) });
    if (op === "list") return JSON.stringify({ ok: fs.readdirSync(subject) });
    if (op === "mkdir") { ensureFolder(subject); return JSON.stringify({ ok: null }); }
    var text = String(data === undefined ? "" : data);
    if (Buffer.byteLength(text, "utf8") > input.maxFileBytes) throw new Error("the text is larger than " + input.maxFileBytes + " bytes");
    ensureFolder(path.dirname(subject));
    if (op === "append") fs.appendFileSync(subject, text, "utf8");
    else fs.writeFileSync(subject, text, "utf8");
    return JSON.stringify({ ok: null });
  } catch (error) {
    return JSON.stringify({ error: String(error && error.message ? error.message : error) });
  }
}
var context = vm.createContext({});
var api;
try {
  vm.runInContext(input.decimal, context, { timeout: input.bootMs, displayErrors: false });
  api = vm.runInContext(input.bootstrap, context, { timeout: input.bootMs, displayErrors: false });
  if (input.files) api.openFiles(hostFiles);
} catch (error) {
  fail("js sandbox: failed to initialise (" + (error && error.message ? error.message : error) + ")");
}
var value;
var thrown;
var threw = false;
try { value = vm.runInContext(input.code, context, { timeout: input.timeoutMs, displayErrors: false }); }
catch (error) { threw = true; thrown = error; }
var logs = [];
try { logs = JSON.parse(api.logsJson()); } catch (error) {}
if (!threw) {
  var rendered;
  try { rendered = String(api.format(value)); } catch (error) { rendered = "the result could not be rendered"; }
  emit({ ok: true, result: rendered, logs: logs });
} else {
  // ⚠️ The realm a vm timeout is thrown FROM differs by runtime, so it must never be the signal.
  // Measured: on bun 1.3.14 the timeout arrives as a HOST Error; on node 24 the watchdog raises it
  // from inside the terminated context, so it is a GUEST object and \`instanceof Error\` is false.
  // Keying off the realm meant timeouts were reported as ordinary errors under node — i.e. only in
  // the packaged sidecar. The runtime-stamped shape is the signal instead.
  var rawMessage = "";
  var rawCode = "";
  try { rawMessage = String(thrown && thrown.message); } catch (error) {}
  try { rawCode = String(thrown && thrown.code); } catch (error) {}
  var timedOut = rawCode === "ERR_SCRIPT_EXECUTION_TIMEOUT" || /Script execution timed out after \\d+ *ms/.test(rawMessage);
  var message;
  if (thrown instanceof Error) message = thrown.name + ": " + thrown.message;
  else {
    try { message = String(api.formatThrown(thrown)); } catch (error) { message = rawMessage || "an error was thrown"; }
  }
  emit({ ok: false, timedOut: timedOut, error: message, logs: logs });
}
process.exit(0);
`

const RUNTIME_PROBE_TOKEN = "novaclaw-js-runtime-ok"
const RUNTIME_PROBE_PROGRAM = [
  `var fs = require("node:fs");`,
  `var input = fs.readFileSync(0, "utf8");`,
  `fs.writeSync(1, input === ${JSON.stringify(RUNTIME_PROBE_TOKEN)} ? ${JSON.stringify(RUNTIME_PROBE_TOKEN)} : "stdin-lost");`,
  `process.exit(0);`,
].join("\n")

const RUNTIME_ENV_OVERLAY: Record<string, string> = { ELECTRON_RUN_AS_NODE: "1", BUN_BE_BUN: "1" }

let runtimeResolution: Promise<string | undefined> | undefined

const probeRuntime = (command: string, env: Record<string, string>): Promise<boolean> =>
  new Promise((resolve) => {
    let spawned: ChildProcess | undefined
    try {
      spawned = spawn(command, ["-e", RUNTIME_PROBE_PROGRAM], {
        env: { ...env, ...RUNTIME_ENV_OVERLAY },
        stdio: ["pipe", "pipe", "ignore"],
        windowsHide: true,
      })
    } catch {
      spawned = undefined
    }
    if (spawned === undefined) return resolve(false)
    const child = spawned
    const releaseOwned = OwnedProcesses.register(child)
    let out = ""
    let settled = false
    const finish = (ok: boolean) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      releaseOwned()
      resolve(ok)
    }
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL")
      } catch {}
      finish(false)
    }, 15_000)
    child.stdout?.on("data", (chunk: Buffer | string) => {
      out += String(chunk)
    })
    child.on("error", () => finish(false))
    child.on("close", () => finish(out.includes(RUNTIME_PROBE_TOKEN)))
    child.stdin?.on("error", () => {})
    try {
      child.stdin?.end(RUNTIME_PROBE_TOKEN)
    } catch {
      finish(false)
    }
  })

const resolveRuntime = (env: Record<string, string>): Promise<string | undefined> => {
  runtimeResolution ??= (async () => {
    const candidates = [process.env.NOVACLAW_JS_RUNTIME, process.execPath, "bun", "node"].filter(
      (candidate): candidate is string => typeof candidate === "string" && candidate.length > 0,
    )
    for (const candidate of candidates) if (await probeRuntime(candidate, env)) return candidate
    return undefined
  })()
  return runtimeResolution
}

export function resetRuntimeCache(): void {
  runtimeResolution = undefined
}

const failed = (error: string, timedOut = false): JsRun => ({ ok: false, error, timedOut, logs: [] })

export async function runJs(code: string, opts?: JsRunOptions): Promise<JsRun> {
  const timeoutMs = opts?.timeoutMs ?? JS_TIMEOUT_MS
  const env = opts?.env ?? AgentJail.unattendedChildEnv(process.env)
  const runtime = await resolveRuntime(env)
  if (runtime === undefined)
    return failed(
      "js sandbox: no JavaScript runtime could be started to evaluate the snippet. Set NOVACLAW_JS_RUNTIME to a bun or node executable.",
    )
  if (opts?.signal?.aborted) return failed("js sandbox: evaluation was cancelled")

  return new Promise<JsRun>((resolve) => {
    let spawned: ChildProcess | undefined
    let spawnError: unknown
    try {
      spawned = spawn(runtime, ["-e", CHILD_PROGRAM], {
        env: { ...env, ...RUNTIME_ENV_OVERLAY },
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      })
    } catch (error) {
      spawnError = error
    }
    if (spawned === undefined)
      return resolve(
        failed(
          `js sandbox: could not start ${runtime} (${spawnError instanceof Error ? spawnError.message : String(spawnError)})`,
        ),
      )
    const child = spawned

    let stdout = ""
    let stderr = ""
    let settled = false
    let killedForTimeout = false
    const releaseOwned = OwnedProcesses.register(child)

    const kill = () => {
      try {
        child.kill("SIGKILL")
      } catch {}
    }
    const settle = (run: JsRun) => {
      if (settled) return
      settled = true
      clearTimeout(hardTimer)
      releaseOwned()
      opts?.signal?.removeEventListener("abort", onAbort)
      resolve(run)
    }
    const onAbort = () => {
      kill()
      settle(failed("js sandbox: evaluation was cancelled"))
    }
    const hardTimer = setTimeout(
      () => {
        killedForTimeout = true
        kill()
      },
      timeoutMs + resolveHardKillGraceMs(opts?.hardKillGraceMs),
    )

    opts?.signal?.addEventListener("abort", onAbort, { once: true })

    child.stdout?.on("data", (chunk: Buffer | string) => {
      stdout += String(chunk)
      if (Buffer.byteLength(stdout, "utf8") > MAX_CHILD_OUTPUT_BYTES) kill()
    })
    child.stderr?.on("data", (chunk: Buffer | string) => {
      if (stderr.length < 4096) stderr += String(chunk)
    })
    child.stdin?.on("error", () => {})
    child.on("error", (error) =>
      settle(
        failed(
          `js sandbox: ${runtime} could not be started (${error instanceof Error ? error.message : String(error)})`,
        ),
      ),
    )
    child.on("close", (exitCode) => {
      let parsed: unknown
      try {
        parsed = JSON.parse(stdout)
      } catch {
        if (killedForTimeout) return settle(failed(`Execution timed out after ${timeoutMs / 1000}s`, true))
        const detail = stderr.trim().split("\n").slice(-3).join(" ").slice(0, 400)
        return settle(
          failed(
            `js sandbox: the evaluation process exited with code ${exitCode} without a result${detail ? ` (${detail})` : ""}`,
          ),
        )
      }
      const result = parsed as {
        ok?: unknown
        result?: unknown
        error?: unknown
        timedOut?: unknown
        logs?: unknown
      }
      const logs = Array.isArray(result.logs) ? result.logs.map((line) => clamp(String(line))) : []
      if (result.ok === true) return settle({ ok: true, result: clamp(String(result.result ?? "")), logs })
      const timedOut = result.timedOut === true
      return settle({
        ok: false,
        timedOut,
        error: timedOut
          ? `Execution timed out after ${timeoutMs / 1000}s`
          : clamp(String(result.error ?? "unknown error")),
        logs,
      })
    })

    try {
      child.stdin?.end(
        JSON.stringify({
          code,
          files: opts?.files,
          maxFileBytes: MAX_FILE_BYTES,
          timeoutMs,
          bootMs: BOOT_TIMEOUT_MS,
          decimal: DECIMAL_SOURCE,
          bootstrap: GUEST_BOOTSTRAP,
        }),
      )
    } catch {
      kill()
      settle(failed("js sandbox: the evaluation request could not be sent to the sandbox"))
    }
  })
}
