import Anthropic from "@anthropic-ai/sdk";
import { PROVIDERS, resolveModel } from "./models.js";

// Anthropic (Claude), through the official SDK; the key comes from
// ANTHROPIC_API_KEY. Differences from OpenAI that are handled here:
//  - no JSON mode: the prompts already ask for JSON and aiTasks.js parses
//    leniently (a fence or a sentence around it is fine);
//  - the conversation must start with a user turn;
//  - Claude 5.x models think by default and thinking tokens count against
//    max_tokens, so effort is "low" and the limit gets headroom - the length
//    of the answer is set by the prompts, not by the limit;
//  - web search is a server tool; the answer may be preceded by remarks made
//    while searching, so only the text after the last search result is used.

const THINKING_HEADROOM = 4000;
const SEARCH_TOOL = { type: "web_search_20260318", name: "web_search", max_uses: 5 };
// Researched answers use the cheapest model, like OpenAI's fixed research model.
const RESEARCH_MODEL = PROVIDERS.anthropic.models.basic.id;

let client;
const sdk = () => (client ??= new Anthropic({ timeout: 180_000 }));

const toAnthropicContent = (content) =>
  typeof content === "string"
    ? content
    : content.map((p) => (p.type === "image" ? { type: "image", source: { type: "base64", media_type: p.mediaType, data: p.data } } : p));

function check(message, task) {
  if (message.stop_reason === "refusal") {
    throw new Error(`Anthropic ${task} request was declined${message.stop_details?.category ? ` (${message.stop_details.category})` : ""}`);
  }
}

async function create(task, params) {
  try {
    return await sdk().messages.create({ ...params, output_config: { effort: "low" } });
  } catch (err) {
    throw new Error(`Anthropic ${task} request failed: ${err.status ?? ""} ${err.message}`.replace("  ", " "));
  }
}

const textOf = (blocks) => blocks.filter((b) => b.type === "text").map((b) => b.text).join("");

export const anthropicBackend = {
  id: "anthropic",
  async complete({ task, model, system, messages, maxTokens }) {
    const turns = messages.map((m) => ({ role: m.role, content: toAnthropicContent(m.content) }));
    if (turns[0]?.role !== "user") turns.unshift({ role: "user", content: "Let's start." });
    const message = await create(task, {
      model: resolveModel("anthropic", model),
      max_tokens: maxTokens + THINKING_HEADROOM,
      ...(system ? { system } : {}),
      messages: turns,
    });
    check(message, task);
    const text = textOf(message.content).trim();
    if (!text) throw new Error(`Anthropic ${task} request returned no text (stop reason: ${message.stop_reason})`);
    return text;
  },

  async search({ task, prompt }) {
    const messages = [{ role: "user", content: prompt }];
    let message;
    // A long search turn can pause; continue it (a few times at most).
    for (let turn = 0; turn < 4; turn++) {
      message = await create(task, { model: RESEARCH_MODEL, max_tokens: 4000 + THINKING_HEADROOM, tools: [SEARCH_TOOL], messages });
      check(message, task);
      if (message.stop_reason !== "pause_turn") break;
      messages.push({ role: "assistant", content: message.content });
    }
    const lastResult = message.content.findLastIndex((b) => b.type === "web_search_tool_result");
    const text = textOf(message.content.slice(lastResult + 1)).trim() || textOf(message.content).trim();
    if (!text) throw new Error(`Anthropic ${task} request returned no text (stop reason: ${message.stop_reason})`);
    return text;
  },
};
