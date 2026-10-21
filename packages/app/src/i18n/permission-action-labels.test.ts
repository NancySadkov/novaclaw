import { describe, expect, test } from "bun:test"
import { PermissionActions } from "@novaclaw/core/permission-actions"
import { dict as en } from "./en"
import { ACTION_LABEL_KEY } from "./permission-action-labels"

const PREFIX = "settings.permissions.tool."

const labelled = (suffix: ".title" | ".description") =>
  Object.keys(en)
    .filter((key) => key.startsWith(PREFIX) && key.endsWith(suffix))
    .map((key) => key.slice(PREFIX.length, -suffix.length))
    .sort()

describe("every permission action is offered in words", () => {
  test("the scan is real — it finds the keys and the actions we know are there", () => {
    expect(labelled(".title").length).toBeGreaterThanOrEqual(30)
    expect(PermissionActions.ALL.length).toBeGreaterThanOrEqual(30)
    expect(labelled(".title")).toContain("bash")
    for (const gone of ["glob", "grep", "list", "external_directory"])
      expect(labelled(".title"), `${gone} names no action`).not.toContain(gone)
  })

  test("🔴 titles and actions are the SAME set", () => {
    expect(
      labelled(".title"),
      "a new action needs `settings.permissions.tool.<action>.title` in en.ts, and a retired one takes its rows with it",
    ).toEqual([...PermissionActions.ALL].sort())
  })

  test("🔴 every title has its description beside it", () => {
    expect(labelled(".description")).toEqual(labelled(".title"))
  })

  test("🔴 every key the picker will ask for actually exists in the bundle", () => {
    const missing = Object.values(ACTION_LABEL_KEY).filter((key) => !(key in en))
    expect(missing, "these label keys are named by the picker and absent from en.ts").toEqual([])
  })

  test("no label is blank, because a blank one renders as the raw action", () => {
    for (const action of labelled(".title")) {
      expect((en as Record<string, string>)[`${PREFIX}${action}.title`]?.trim(), action).not.toBe("")
      expect((en as Record<string, string>)[`${PREFIX}${action}.description`]?.trim(), action).not.toBe("")
    }
  })
})
