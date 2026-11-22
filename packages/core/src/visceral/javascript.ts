export * as VisceralJavaScript from "./javascript"

import { HostExec } from "../host-exec"
import { runJs } from "../tool/js-run"

export const TIMEOUT_MS = 3_000

export type Evaluated = { readonly value: string } | { readonly error: string }

export const asExpression = (written: string): string =>
  `(function(){ var __written = (${written}\n); return typeof __written === "function" ? __written() : __written })()`

export const evaluate = async (
  javascript: string,
  egress: Record<string, string> | undefined,
  signal?: AbortSignal,
): Promise<Evaluated> => {
  const env = HostExec.childEnv({ consent: "none", egress }).vars
  const run = (source: string) => runJs(source, { timeoutMs: TIMEOUT_MS, env, ...(signal === undefined ? {} : { signal }) })
  const asValue = await run(asExpression(javascript))
  const ran = asValue.ok || !/SyntaxError/.test(asValue.error) ? asValue : await run(javascript)
  return ran.ok ? { value: ran.result } : { error: ran.error }
}
