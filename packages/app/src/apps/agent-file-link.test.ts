import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { agentFileResolver, downloadHostFile, downloadHostPath, fileUrl, hostFile, setAgentFileDirectory } from "./agent-file-link"
import { setInstanceBase, setInstanceTicketMinter } from "./instance-origin"


describe("what counts as a file on this machine", () => {
  test("a Windows path, in either slash", () => {
    expect(hostFile(String.raw`C:\data\scratch\theron\chart.svg`)).toEqual({
      directory: "C:/data/scratch/theron",
      name: "chart.svg",
      image: true,
    })
    expect(hostFile("C:/data/scratch/theron/notes.md")).toEqual({
      directory: "C:/data/scratch/theron",
      name: "notes.md",
      image: false,
    })
  })

  test("a POSIX path", () => {
    expect(hostFile("/home/nancy/report.pdf")).toEqual({
      directory: "/home/nancy",
      name: "report.pdf",
      image: false,
    })
  })

  test("a file:// URL, which is how a model most often writes one", () => {
    expect(hostFile("file:///C:/data/out.png")).toEqual({ directory: "C:/data", name: "out.png", image: true })
    expect(hostFile("file:///home/nancy/my%20notes/plan.md")).toEqual({
      directory: "/home/nancy/my notes",
      name: "plan.md",
      image: false,
    })
  })

  test("images are decided by EXTENSION, case-insensitively", () => {
    expect(hostFile("/tmp/a.PNG")?.image).toBe(true)
    expect(hostFile("/tmp/a.svg")?.image).toBe(true)
    expect(hostFile("/tmp/a.txt")?.image).toBe(false)
    expect(hostFile("/tmp/LICENSE")?.image).toBe(false)
  })

  test("a query or fragment is not part of the name", () => {
    expect(hostFile("/tmp/chart.svg#legend")).toEqual({ directory: "/tmp", name: "chart.svg", image: true })
  })

  test("🔴 web and non-file schemes are LEFT ALONE", () => {
    for (const href of [
      "https://novaclaw.app/docs",
      "http://127.0.0.1:4096/",
      "mailto:nancy\example.com",
      "#section",
      "./relative.md",
      "docs/guide.md",
      "",
      undefined,
    ])
      expect({ href, file: hostFile(href) }).toEqual({ href, file: undefined })
  })

  test("a bare root or a directory is not a file", () => {
    expect(hostFile("/")).toBeUndefined()
    expect(hostFile("/tmp/")).toBeUndefined()
  })

  test("🔴 a path rooted on ANOTHER MACHINE is not a host file", () => {
    for (const href of [
      "//attacker.example/share/chart.png",
      String.raw`\\attacker.example\share\chart.png`,
      "file://///attacker.example/share/chart.png",
      "///attacker.example/share/chart.png",
    ])
      expect({ href, file: hostFile(href) }).toEqual({ href, file: undefined })
  })

  test("the refusal is about the ROOT, not the words — a local path with the same name resolves", () => {
    expect(hostFile("/share/chart.png")).toEqual({ directory: "/share", name: "chart.png", image: true })
    expect(hostFile("C:/share/chart.png")?.name).toBe("chart.png")
  })

  test("a share is readable when the CALLER says the user chose it", () => {
    expect(hostFile("//fileserver/team/q3.pdf", { remote: true })).toEqual({
      directory: "//fileserver/team",
      name: "q3.pdf",
      image: false,
    })
  })
})

describe("the URL that serves it", () => {
  test("both halves are encoded", () => {
    const url = fileUrl("http://127.0.0.1:4096", {
      directory: "C:/my data/scratch",
      name: "a chart.svg",
      image: true,
    })
    expect(url).toBe(
      "http://127.0.0.1:4096/api/fs/read/a%20chart.svg?location%5Bdirectory%5D=C%3A%2Fmy%20data%2Fscratch",
    )
  })

  test("a trailing slash on the base does not double up", () => {
    expect(fileUrl("http://x/", { directory: "/tmp", name: "a.txt", image: false })).toContain("http://x/api/fs/read/")
  })

  test("a ticket rides the query when there is one, and the parameter is absent when there is not", () => {
    const file = { directory: "/tmp", name: "a.txt", image: false }
    expect(fileUrl("http://x", file, "tk 1")).toBe(
      "http://x/api/fs/read/a.txt?location%5Bdirectory%5D=%2Ftmp&ticket=tk%201",
    )
    expect(fileUrl("http://x", file)).not.toContain("ticket")
  })

  test("🔴 no credential ever rides this URL", () => {
    const url = fileUrl("http://x", { directory: "/tmp", name: "a.txt", image: false }, "tk-1")
    expect(url).not.toContain("auth_token")
    expect(url).not.toContain("password")
  })
})

describe("the resolver the renderer is handed", () => {
  test("a host image is named and marked, and carries no URL at all", () => {
    expect(agentFileResolver.target("/tmp/chart.svg")).toEqual({ name: "chart.svg", image: true })
  })

  test("a host file resolves, and is NOT an image", () => {
    expect(agentFileResolver.target("/tmp/report.pdf")?.image).toBe(false)
  })

  test("🔴 a web URL resolves to nothing — the renderer must leave it alone", () => {
    expect(agentFileResolver.target("https://novaclaw.app")).toBeUndefined()
  })
})

describe("the download click", () => {
  const clicked: { href: string; download: string }[] = []
  const native = HTMLAnchorElement.prototype.click

  beforeEach(() => {
    clicked.length = 0
    HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
      clicked.push({ href: this.getAttribute("href") ?? "", download: this.download })
    }
  })

  afterEach(() => {
    HTMLAnchorElement.prototype.click = native
    setInstanceTicketMinter(undefined)
    setInstanceBase("")
  })

  const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

  test("mints a ticket for THIS file and hands the browser a URL carrying it", async () => {
    const asked: string[] = []
    setInstanceBase("http://spark-0693.local:4096")
    setInstanceTicketMinter(async (directory, name) => {
      asked.push(directory + "|" + name)
      return "tk-42"
    })

    downloadHostFile("/data/reports/q3.pdf")
    await settle()

    expect(asked).toEqual(["/data/reports|q3.pdf"])
    expect(clicked).toEqual([
      {
        href: "http://spark-0693.local:4096/api/fs/read/q3.pdf?location%5Bdirectory%5D=%2Fdata%2Freports&ticket=tk-42",
        download: "q3.pdf",
      },
    ])
  })

  test("🔴 the ticket is minted at CLICK time, once per click — never once per render", async () => {
    const minted: string[] = []
    setInstanceTicketMinter(async () => {
      const ticket = "tk-" + minted.length
      minted.push(ticket)
      return ticket
    })

    downloadHostFile("/tmp/a.txt")
    await settle()
    downloadHostFile("/tmp/a.txt")
    await settle()

    expect(minted).toEqual(["tk-0", "tk-1"])
    expect(clicked.map((entry) => entry.href)).toEqual([
      "/api/fs/read/a.txt?location%5Bdirectory%5D=%2Ftmp&ticket=tk-0",
      "/api/fs/read/a.txt?location%5Bdirectory%5D=%2Ftmp&ticket=tk-1",
    ])
  })

  test("a refused mint degrades to the unticketed URL rather than to nothing", async () => {
    setInstanceTicketMinter(async () => {
      throw new Error("mint refused")
    })

    downloadHostFile("/tmp/a.txt")
    await settle()

    expect(clicked).toEqual([{ href: "/api/fs/read/a.txt?location%5Bdirectory%5D=%2Ftmp", download: "a.txt" }])
  })

  test("nothing connected still downloads, same-origin and unticketed", async () => {
    downloadHostFile("/tmp/a.txt")
    await settle()
    expect(clicked.map((entry) => entry.href)).toEqual(["/api/fs/read/a.txt?location%5Bdirectory%5D=%2Ftmp"])
  })

  test("a path it cannot parse downloads nothing at all", async () => {
    setInstanceTicketMinter(async () => "tk-1")
    downloadHostFile("not-a-path")
    await settle()
    expect(clicked).toEqual([])
  })

  test("🔴 the chat click refuses a remote root; the Files browser, where the user chose it, does not", async () => {
    setInstanceTicketMinter(async () => "tk-1")

    downloadHostFile("//fileserver/team/q3.pdf")
    await settle()
    expect(clicked).toEqual([])

    downloadHostPath("//fileserver/team/q3.pdf")
    await settle()
    expect(clicked).toHaveLength(1)
    expect(clicked[0]!.href).toContain("%2F%2Ffileserver%2Fteam")
  })

  test("the chat's resolver and the Files browser reach the same download", async () => {
    setInstanceTicketMinter(async () => "tk-1")

    agentFileResolver.download("/data/reports/q3.pdf")
    await settle()
    downloadHostPath("/data/reports/q3.pdf")
    await settle()

    expect(clicked).toHaveLength(2)
    expect(clicked[0]).toEqual(clicked[1]!)
  })
})

describe("a relative path a colleague writes inside its own folder", () => {
  afterEach(() => setAgentFileDirectory(undefined))

  test("is read under the session's working folder, which is where media/ lives", () => {
    setAgentFileDirectory(String.raw`C:\Users\nangl\d\elara`)
    expect(hostFile("media/image-516.png")).toEqual({
      directory: "C:/Users/nangl/d/elara/media",
      name: "image-516.png",
      image: true,
    })
    expect(agentFileResolver.target("media/image-516.png")).toEqual({ name: "image-516.png", image: true })
    expect(hostFile("./media/clip.mp4")?.directory).toBe("C:/Users/nangl/d/elara/media")
    expect(hostFile("media/clip.mp4")?.media).toEqual({ kind: "video", mime: "video/mp4" })
  })

  test("cannot climb out of the folder, and an absolute path ignores the folder", () => {
    setAgentFileDirectory("/home/nancy/elara")
    expect(hostFile("../secrets.png")).toBeUndefined()
    expect(hostFile("media/../../secrets.png")).toBeUndefined()
    expect(hostFile("/tmp/x.png")).toEqual({ directory: "/tmp", name: "x.png", image: true })
  })

  test("without a folder a relative path stays a document-relative link", () => {
    setAgentFileDirectory(undefined)
    expect(hostFile("media/x.png")).toBeUndefined()
    expect(hostFile("docs/guide.md")).toBeUndefined()
  })
})
