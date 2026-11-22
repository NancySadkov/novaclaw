import { afterEach, describe, expect, test } from "bun:test"
import { parseWithFileRenderer } from "@novaclaw/ui/context/marked"
import { sanitizeMarkdown } from "@novaclaw/session-ui/markdown-cache"
import { handleAgentFileClick } from "@novaclaw/session-ui/markdown-agent-file"
import { PLAYER_CLASS, agentFileResolver, hostFile, setAgentFilePlayerLabels } from "@/apps/agent-file-link"
import { setInstanceFileReader } from "@/apps/instance-origin"

const reads: string[] = []

const mount = async (markdown: string): Promise<HTMLElement> => {
  const host = document.createElement("div")
  host.innerHTML = sanitizeMarkdown(await parseWithFileRenderer(markdown, agentFileResolver))
  document.body.appendChild(host)
  host.addEventListener("click", (event) => handleAgentFileClick(event as MouseEvent, () => agentFileResolver))
  return host
}

const click = (element: Element) => element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }))
const settle = () => new Promise((resolve) => setTimeout(resolve, 10))

afterEach(() => {
  reads.length = 0
  setInstanceFileReader(undefined)
  document.body.innerHTML = ""
})

describe("a recording or a clip a colleague links in the chat", () => {
  test("is told apart from other files by its name", () => {
    expect(hostFile("C:/work/media/song.flac")?.media).toEqual({ kind: "audio", mime: "audio/flac" })
    expect(hostFile("/home/n/media/clip.MP4")?.media).toEqual({ kind: "video", mime: "video/mp4" })
    expect(hostFile("C:/work/media/picture.png")?.media).toBeUndefined()
    expect(hostFile("C:/work/report.pdf")?.media).toBeUndefined()
    expect(agentFileResolver.target("C:/work/media/song.flac")).toEqual({ name: "song.flac", image: false, media: "audio" })
  })

  test("plays under its link on a click, read through the instance, and closes on a second click", async () => {
    setInstanceFileReader(async (directory, name) => {
      reads.push(`${directory}/${name}`)
      return { type: "binary", content: btoa("FLACDATA"), encoding: "base64", mimeType: "audio/flac" } as never
    })
    setAgentFilePlayerLabels({ save: "Save the file" })
    const host = await mount("Here is the song: [song](C:/work/media/song.flac)")
    const link = host.querySelector<HTMLAnchorElement>("a[data-agent-file]")!
    expect(link.getAttribute("data-agent-media")).toBe("audio")
    expect(link.getAttribute("href")).toBe("#")
    expect(host.querySelector("audio")).toBeNull()

    click(link)
    await settle()
    expect(reads).toEqual(["C:/work/media/song.flac"])
    const holder = link.nextElementSibling as HTMLElement
    expect(holder.classList.contains(PLAYER_CLASS)).toBe(true)
    const player = holder.querySelector("audio")!
    expect(player.controls).toBe(true)
    expect(player.src.startsWith("blob:")).toBe(true)
    expect(holder.querySelector("button")!.textContent).toBe("Save the file")

    click(link)
    await settle()
    expect(host.querySelector(`.${PLAYER_CLASS}`)).toBeNull()
    expect(reads.length).toBe(1)
  })

  test("a clip gets a video player; a file that is neither is still saved, not played", async () => {
    setInstanceFileReader(async () => ({ type: "binary", content: btoa("MP4"), encoding: "base64", mimeType: "video/mp4" }) as never)
    const host = await mount("[clip](C:/work/media/clip.mp4) and [report](C:/work/report.pdf)")
    const [clip, report] = [...host.querySelectorAll<HTMLAnchorElement>("a[data-agent-file]")]
    expect(report!.hasAttribute("data-agent-media")).toBe(false)
    click(clip!)
    await settle()
    expect(clip!.nextElementSibling!.querySelector("video")).not.toBeNull()
    click(report!)
    await settle()
    expect(host.querySelectorAll(`.${PLAYER_CLASS}`).length).toBe(1)
  })
})
