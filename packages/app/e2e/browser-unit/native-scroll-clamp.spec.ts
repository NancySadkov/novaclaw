import { expect, test } from "@playwright/test"

test("keeps the bottom-pin controller following through layout changes until the user scrolls", async ({ page }) => {
  await page.goto("/")
  await page.setContent(`
    <style>
      #timeline { height: 240px; width: 500px; overflow-y: auto; }
      .row { height: 90px; }
    </style>
    <div id="timeline" tabindex="0"><div id="content">
      ${Array.from({ length: 12 }, (_, index) => `<div class="row">row ${index}</div>`).join("")}
      <details id="working" open><summary>Working</summary><div style="height:600px">live work</div></details>
    </div></div>
  `)

  await page.evaluate(async () => {
    const { createBottomPinController } = await import("/src/pages/session/timeline/native-scroll.ts")
    const scroller = document.getElementById("timeline")!
    const content = document.getElementById("content")!
    let pinned = true
    const controller = createBottomPinController({
      scroller,
      content,
      pinned: () => pinned,
      setPinned: (value: boolean) => (pinned = value),
    })
    Object.assign(window, { uixPin: { controller, pinned: () => pinned } })
  })

  const gap = () =>
    page.locator("#timeline").evaluate((element) => element.scrollHeight - element.scrollTop - element.clientHeight)
  await expect.poll(gap).toBeLessThanOrEqual(2)

  await page.waitForTimeout(1_100)
  await page.locator("#timeline").evaluate((timeline) => {
    timeline.scrollTop -= 20
  })
  await expect.poll(gap).toBeGreaterThan(10)
  await expect
    .poll(() => page.evaluate(() => (window as never as { uixPin: { pinned: () => boolean } }).uixPin.pinned()))
    .toBe(false)

  await page.locator("#timeline").evaluate((timeline) => (timeline.scrollTop = timeline.scrollHeight))
  await expect.poll(gap).toBeLessThanOrEqual(2)
  await expect
    .poll(() => page.evaluate(() => (window as never as { uixPin: { pinned: () => boolean } }).uixPin.pinned()))
    .toBe(true)
  await page.waitForTimeout(100)
  await page.locator("#timeline").evaluate((timeline) => timeline.dispatchEvent(new Event("scroll")))
  await expect
    .poll(() => page.evaluate(() => (window as never as { uixPin: { pinned: () => boolean } }).uixPin.pinned()))
    .toBe(true)

  await page.locator("#content").evaluate((content) => {
    const growth = document.createElement("div")
    growth.style.height = "900px"
    content.prepend(growth)
  })
  await expect.poll(gap).toBeLessThanOrEqual(2)

  await page.locator("#working").evaluate((details: HTMLDetailsElement) => (details.open = false))
  await expect.poll(gap).toBeLessThanOrEqual(2)

  await page.locator("#content").evaluate((content) => {
    content.replaceChildren()
    const timeline = content.parentElement!
    timeline.scrollTop = 0
    timeline.dispatchEvent(new Event("scroll"))
  })
  await expect
    .poll(() => page.evaluate(() => (window as never as { uixPin: { pinned: () => boolean } }).uixPin.pinned()))
    .toBe(true)
  await page.locator("#content").evaluate((content) => {
    content.innerHTML = Array.from({ length: 12 }, (_, index) => `<div class="row">new chat ${index}</div>`).join("")
  })
  await expect.poll(gap).toBeLessThanOrEqual(2)

  await page.locator("#timeline").hover()
  await page.mouse.wheel(0, -20)
  await expect.poll(gap).toBeGreaterThan(10)
  await expect
    .poll(() => page.evaluate(() => (window as never as { uixPin: { pinned: () => boolean } }).uixPin.pinned()))
    .toBe(false)
  await page.evaluate(() =>
    (window as never as { uixPin: { controller: { scrollToBottom: () => void } } }).uixPin.controller.scrollToBottom(),
  )
  await expect.poll(gap).toBeLessThanOrEqual(2)
})
