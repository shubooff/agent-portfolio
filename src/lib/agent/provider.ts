import { createAnthropic } from "@ai-sdk/anthropic";

// The base URL is fixed because `@ai-sdk/anthropic` otherwise reads `ANTHROPIC_BASE_URL` from the
// environment and sends the key wherever it points. This is the package's own default.
export const PROVIDER_BASE_URL = "https://api.anthropic.com/v1";

export function liveModel(
  apiKey: string,
  modelId: string,
): ReturnType<ReturnType<typeof createAnthropic>> {
  return createAnthropic({ apiKey, baseURL: PROVIDER_BASE_URL })(modelId);
}
