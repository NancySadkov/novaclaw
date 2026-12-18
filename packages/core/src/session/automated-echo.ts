
import { VisceralScan } from "../visceral/scan"

const ECHO_RE = new RegExp(
  String.raw`(?:^|\r?\n)` +
    String.raw`[^\S\r\n]*` +
    String.raw`Automated\s+(?:NovaClaw\s+)?(?:steer|check|recall|nudge|harness|memory)` +
    String.raw`[\s,:\u2014\u2013\-]+` +
    String.raw`(?:not you|not a message from [^\].\r\n]{1,80})` +
    String.raw`[.\s,:\u2014\u2013\-]*`,
  "gi",
)

export const stripAutomatedEcho = (text: string): string => {
  if (!text) return ""
  const stripped = text.replace(ECHO_RE, (match, offset) => (offset === 0 ? "" : "\n"))
  return stripped === text ? text : stripped.trimStart()
}

export const readerText = (text: string): string => VisceralScan.unescaped(stripAutomatedEcho(text))
