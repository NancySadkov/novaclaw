export * as VisceralJavaScript from "./javascript"

import { HostExec } from "../host-exec"
import { runJs } from "../tool/js-run"

export const TIMEOUT_MS = 3_000

export type Evaluated = { readonly value: string } | { readonly error: string }

export const asExpression = (written: string): string =>
  `(function(){ var __written = (${written}\n); return typeof __written === "function" ? __written() : __written })()`

export const clockPrelude = (offsetMs: number): string =>
  !Number.isFinite(offsetMs) || Math.round(offsetMs) === 0
    ? ""
    : `(function(){var shift=${Math.round(offsetMs)};var Real=Date;var now=function(){return Real.now()+shift};` +
      "function Shifted(){var args=Array.prototype.slice.call(arguments);" +
      "if(!(this instanceof Shifted))return new Real(now()).toString();" +
      "return args.length===0?new Real(now()):new (Function.prototype.bind.apply(Real,[null].concat(args)))()}" +
      "Shifted.prototype=Real.prototype;Shifted.now=now;Shifted.UTC=Real.UTC;Shifted.parse=Real.parse;globalThis.Date=Shifted})();\n"

export const evaluate = async (
  javascript: string,
  egress: Record<string, string> | undefined,
  signal?: AbortSignal,
  offsetMs = 0,
): Promise<Evaluated> => {
  const env = HostExec.childEnv({ consent: "none", egress }).vars
  const prelude = clockPrelude(offsetMs)
  const run = (source: string) => runJs(prelude + source, { timeoutMs: TIMEOUT_MS, env, ...(signal === undefined ? {} : { signal }) })
  const asValue = await run(asExpression(javascript))
  const ran = asValue.ok || !/SyntaxError/.test(asValue.error) ? asValue : await run(javascript)
  return ran.ok ? { value: ran.result } : { error: ran.error }
}
