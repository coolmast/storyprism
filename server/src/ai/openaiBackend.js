import { resolveModel } from "./models.js";

// OpenAI: chat completions for text/JSON, the Responses API (web_search tool)
// for researched answers. Plain fetch; the key comes from OPENAI_API_KEY.

// Web-search-backed facts stay on a fixed cheap model rather than the user's
// text-model choice: not every model supports the Responses API's web_search
// tool, and getting facts right matters more here than matching style.
const RESEARCH_MODEL = "gpt-4o-mini";

const headers = () => ({ Authorization: `Bearer ${process.env.OPENAI_API_KEY}`, "Content-Type": "application/json" });

const toOpenAiContent = (content) =>
  typeof content === "string"
    ? content
    : content.map((p) => (p.type === "image" ? { type: "image_url", image_url: { url: `data:${p.mediaType};base64,${p.data}` } } : p));

async function post(url, body, task) {
  const res = await fetch(url, { method: "POST", headers: headers(), body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`OpenAI ${task} request failed: ${res.status} ${await res.text()}`);
  return res.json();
}

function responseText(data) {
  if (data.output_text) return data.output_text;
  const msg = data.output?.find((o) => o.type === "message");
  return msg?.content?.find((c) => c.type === "output_text")?.text || "";
}

export const openaiBackend = {
  id: "openai",
  async complete({ task, model, system, messages, maxTokens, json }) {
    const all = [...(system ? [{ role: "system", content: system }] : []), ...messages.map((m) => ({ ...m, content: toOpenAiContent(m.content) }))];
    const data = await post(
      "https://api.openai.com/v1/chat/completions",
      { model: resolveModel("openai", model), messages: all, ...(json ? { response_format: { type: "json_object" } } : {}), max_tokens: maxTokens },
      task
    );
    return data.choices[0].message.content.trim();
  },
  async search({ task, prompt }) {
    const data = await post("https://api.openai.com/v1/responses", { model: RESEARCH_MODEL, tools: [{ type: "web_search" }], input: prompt }, task);
    return responseText(data).trim();
  },
};
