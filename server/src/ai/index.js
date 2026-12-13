import { createProvider } from "./aiTasks.js";
import { openaiBackend } from "./openaiBackend.js";
import { anthropicBackend } from "./anthropicBackend.js";
import { PROVIDERS, DEFAULT_TIER } from "./models.js";

// Which AI providers are usable is decided by the keys in the environment:
// OPENAI_API_KEY and/or ANTHROPIC_API_KEY. With both set, a story picks one
// (story.aiProvider, editor: AI assistant settings); AI_PROVIDER names the
// default for stories that did not (otherwise OpenAI, as before).

const BACKENDS = { openai: openaiBackend, anthropic: anthropicBackend };
const providers = {};

export const isAvailable = (id) => !!PROVIDERS[id] && !!process.env[PROVIDERS[id].keyEnv];
export const availableProviders = () => Object.keys(PROVIDERS).filter(isAvailable);

export function defaultProviderId() {
  const wanted = process.env.AI_PROVIDER;
  if (wanted && isAvailable(wanted)) return wanted;
  return availableProviders()[0] || null;
}

// The provider for a story's choice; a choice that is not available (key
// removed since) falls back to the default one.
export function getProvider(id) {
  const use = isAvailable(id) ? id : defaultProviderId();
  if (!use) throw new Error("No AI provider configured — set OPENAI_API_KEY or ANTHROPIC_API_KEY in server/.env");
  return (providers[use] ??= createProvider(BACKENDS[use]));
}

// For the editor's picker.
export function describeProviders() {
  return {
    providers: availableProviders().map((id) => ({
      id,
      label: PROVIDERS[id].label,
      models: Object.entries(PROVIDERS[id].models).map(([tier, m]) => ({ id: m.id, tier, label: m.label })),
    })),
    defaultProvider: defaultProviderId(),
    defaultTier: DEFAULT_TIER,
  };
}
