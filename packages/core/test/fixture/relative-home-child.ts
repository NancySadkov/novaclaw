import { Global } from "@novaclaw/core/global"

const [mode, childDirectory] = process.argv.slice(2)

if (mode === "child") {
  process.stdout.write(JSON.stringify({ data: Global.Path.data, env: process.env.NOVACLAW_HOME }) + "\n")
} else {
  const parentData = Global.Path.data
  const child = Bun.spawn([process.execPath, import.meta.path, "child"], {
    cwd: childDirectory,
    env: process.env,
    stdout: "pipe",
    stderr: "inherit",
  })
  const childReport = JSON.parse((await new Response(child.stdout).text()).trim()) as { data: string; env: string }
  await child.exited
  process.stdout.write(JSON.stringify({ parent: parentData, child: childReport.data, childEnv: childReport.env }) + "\n")
}
