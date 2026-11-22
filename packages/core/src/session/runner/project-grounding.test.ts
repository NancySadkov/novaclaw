import { describe, expect, test } from "bun:test"
import { ProjectGrounding } from "./project-grounding"

describe("project grounding copy", () => {
  test("names a useful project root and Git without inventing a drive-root workspace", () => {
    expect(
      ProjectGrounding.render({ directory: "/repo/packages/core", root: "/repo", vcs: { type: "git" } }),
    ).toContain("Project root: /repo")
    expect(ProjectGrounding.render({ directory: "C:\\work", root: "C:\\" })).not.toContain("Project root:")
  })

  test("renders Windows locations with separators intact", () => {
    expect(
      ProjectGrounding.render({ directory: "C:\\Users\\nangl\\.local\\share\\novaclaw", root: "C:\\Users\\nangl\\.local" }),
    ).toContain("Current working folder: C:/Users/nangl/.local/share/novaclaw\nProject root: C:/Users/nangl/.local")
  })
})
