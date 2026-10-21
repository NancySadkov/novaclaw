export function testProviderConfig(llmUrl: string) {
  return {
    formatter: false,
    models: {
      "test-model": {
        name: "Test Model",
        url: llmUrl,
        capabilities: {
          tools: true,
          input: ["text"],
          output: ["text"],
        },
        limit: { context: 100_000, output: 10_000 },
      },
    },
  }
}
