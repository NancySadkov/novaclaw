import { define, type Plugin } from "@novaclaw/plugin/v2/promise"

const plugin: Plugin = define({
  id: "healthy-plugin",
  setup: async (ctx) => {
    await ctx.agent.declare([
      { id: "healthy", set: { description: "Loaded after broken plugins", mode: "subagent" } },
    ])
  },
})

export default plugin
