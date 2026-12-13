// The AI providers and the models behind the three levels the editor offers
// ("Basic", "Balanced", "Most advanced"). A story stores one model id
// (story.aiTextModel) and optionally a provider (story.aiProvider); an id
// from another provider is mapped to the same level, so switching provider
// keeps the level the user picked and old stories keep working.

export const TIERS = ["basic", "balanced", "advanced"];
export const DEFAULT_TIER = "balanced";

export const PROVIDERS = {
  openai: {
    label: "OpenAI",
    keyEnv: "OPENAI_API_KEY",
    models: {
      basic: { id: "gpt-4o-mini", label: "Basic (fastest, cheapest)" },
      balanced: { id: "gpt-4o", label: "Balanced" },
      advanced: { id: "gpt-4.1", label: "Most advanced" },
    },
  },
  anthropic: {
    label: "Anthropic (Claude)",
    keyEnv: "ANTHROPIC_API_KEY",
    models: {
      basic: { id: "claude-haiku-5-5", label: "Basic (fastest, cheapest)" },
      balanced: { id: "claude-sonnet-5-5", label: "Balanced" },
      advanced: { id: "claude-opus-5-5", label: "Most advanced" },
    },
  },
};

export function tierOfModel(id) {
  for (const p of Object.values(PROVIDERS)) {
    for (const [tier, m] of Object.entries(p.models)) if (m.id === id) return tier;
  }
  return null;
}

export const isKnownModelId = (id) => tierOfModel(id) !== null;

// The model id to use at `providerId` for a stored model id (or null = default level).
export function resolveModel(providerId, storedId) {
  return PROVIDERS[providerId].models[tierOfModel(storedId) || DEFAULT_TIER].id;
}
