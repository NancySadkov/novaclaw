import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"

const SESSION = readFileSync(path.resolve(import.meta.dir, "session.tsx"), "utf8")
const PANEL = readFileSync(path.resolve(import.meta.dir, "session", "officer-stats-screen.tsx"), "utf8")
const SECTION = readFileSync(path.resolve(import.meta.dir, "session", "session-files-section.tsx"), "utf8")
const CONTEXT = readFileSync(
  path.resolve(import.meta.dir, "..", "components", "session", "session-context-tab.tsx"),
  "utf8",
)

const code = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^[ \t]*\/\/.*$/gm, "")

describe("the obsolete plaque is gone, with its roots", () => {
  test("🔴 the Stop / See changes / Retry banner is not rendered anywhere", () => {
    for (const literal of ["See changes", "This chat needs attention.", "This chat is recovering automatically."]) {
      expect(code(SESSION), `the obsolete plaque still renders ${JSON.stringify(literal)}`).not.toContain(literal)
    }
  })

  test("the machinery that existed only to serve the plaque is removed, not left dormant", () => {
    for (const dead of ["executionAttention", "showChangedFiles", "recoveryChanges", "visibleExecutionAttention"]) {
      expect(code(SESSION), `${dead} survived the plaque removal`).not.toContain(dead)
    }
  })
})

describe("the panel keeps ONE official road, and the file lists live in the inspector", () => {
  test("the inspector has separate Context, Changes and All files tabs", () => {
    const panel = code(PANEL)
    expect(panel, "the Review tab is back").not.toContain('value="review"')
    for (const value of ["context", "changes", "all"]) {
      expect(panel).toContain(`value="${value}"`)
    }
  })

  test("the stats screen still has a way back to the chat", () => {
    expect(panel_has("SessionContextTab")).toBe(true)
    expect(code(PANEL)).toContain('view().reviewPanel.close()')
  })

  test("🔴 the file list and the changes list were PORTED, not dropped", () => {
    const section = code(SECTION)
    expect(section, "the changes list is gone — the app has no diff view").toContain("allowed={diffFiles()}")
    expect(section, "the file list is gone — the app has no file browser").toContain("modified={diffFiles()}")
    expect(section, "a changed file no longer focuses its diff").toContain("props.focusDiff(node.path)")
    expect(section, "a listed file no longer opens in the preview").toContain("props.openFile(node.path)")
    expect(code(PANEL)).toContain("<SessionFilesSection")
    expect(code(CONTEXT)).not.toContain("props.files")
    expect(code(PANEL)).toContain('mode="changes"')
    expect(code(PANEL)).toContain('mode="all"')
  })

  test("🔴 nothing can OPEN the file tree any more, because there is no longer one to open", () => {
    const commands = readFileSync(path.resolve(import.meta.dir, "session", "use-session-commands.tsx"), "utf8")
    expect(code(commands), "a command can still toggle the removed file tree").not.toContain("fileTree.toggle")
    expect(code(SESSION), "the conversation still reserves a rail for the removed tree").not.toContain(
      "layout.fileTree.width()",
    )
    expect(code(PANEL), "the side panel still reads the removed tree").not.toContain("layout.fileTree")
  })

  test("the file tree is populated for the INSPECTOR, which is what renders it now", () => {
    const session = code(SESSION)
    expect(session).toContain("if (!view().reviewPanel.opened()) return")
    expect(session).toContain('file.tree.refresh("")')
  })

  test("the KIND map is not re-inlined in the component, so it cannot drift from the tested copy", () => {
    const section = code(SECTION)
    expect(section, "the component inlines its own kind map again").toContain("diffKinds(props.diffs)")
    expect(section, "the component inlines its own path list again").toContain("diffPaths(props.diffs)")
    expect(section, "the component re-normalizes paths itself").not.toMatch(/replace(All)?\(/)
  })
})

function panel_has(needle: string) {
  return code(PANEL).includes(needle)
}
