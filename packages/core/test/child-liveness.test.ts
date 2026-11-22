import { expect, test } from "bun:test"
import { Effect } from "effect"
import { ChildProcess } from "effect/unstable/process"
import { AppProcess } from "@novaclaw/core/process"
import { ChildLiveness } from "@novaclaw/core/util/child-liveness"

const run = (command: ChildProcess.Command) =>
  Effect.runPromise(
    AppProcess.Service.use((processes) => processes.run(command)).pipe(Effect.provide(AppProcess.defaultLayer)),
  )

test.skipIf(process.platform !== "win32")(
  "🔴 a finished command whose pipe is held by a background child settles with its output instead of waiting for it",
  async () => {
    const started = Date.now()
    const result = await run(
      ChildProcess.make("cmd", ["/d", "/c", "echo before& start /b ping -n 12 127.0.0.1"], { stdin: "ignore" }),
    )
    const elapsed = Date.now() - started
    expect(result.exitCode).toBe(0)
    expect(result.stdout.toString()).toContain("before")
    expect(elapsed).toBeLessThan(8_000)
  },
  20_000,
)

test("a plain command still reports its full output and exit code", async () => {
  const result = await run(
    process.platform === "win32"
      ? ChildProcess.make("cmd", ["/d", "/c", "echo ok"], { stdin: "ignore" })
      : ChildProcess.make("sh", ["-c", "echo ok"], { stdin: "ignore" }),
  )
  expect(result.exitCode).toBe(0)
  expect(result.stdout.toString().trim()).toBe("ok")
})

test("the liveness poll notices a gone process only after the grace window", async () => {
  let now = 0
  let gone = 0
  const fake = { pid: 0x7ffffff0, stdio: [] } as unknown as Parameters<typeof ChildLiveness.watch>[0]
  const watch = ChildLiveness.watch(fake, () => false, () => gone++, { pollMs: 5, graceMs: 100, now: () => now })
  await Bun.sleep(30)
  expect(gone).toBe(0)
  now = 150
  await Bun.sleep(30)
  expect(gone).toBe(1)
  watch.stop()
})

test("a living process is never reported gone", async () => {
  let gone = 0
  const self = { pid: process.pid, stdio: [] } as unknown as Parameters<typeof ChildLiveness.watch>[0]
  const watch = ChildLiveness.watch(self, () => false, () => gone++, { pollMs: 5, graceMs: 0 })
  await Bun.sleep(40)
  watch.stop()
  expect(gone).toBe(0)
})
