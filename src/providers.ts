import { z } from "zod";

export const ProviderSchema = z.enum(["groq", "openai", "openrouter"]);
export type ProviderId = z.infer<typeof ProviderSchema>;

const providerBaseUrls: Record<ProviderId, string> = {
  groq: "https://api.groq.com/openai/v1",
  openai: "https://api.openai.com/v1",
  openrouter: "https://openrouter.ai/api/v1",
};

export function getProviderConfig(provider: ProviderId) {
  return {
    baseUrl: providerBaseUrls[provider],
    modelsUrl: `${providerBaseUrls[provider]}/models`,
  };
}
