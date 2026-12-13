// What the AI providers send must not change by accident. Every AI function is
// called against a mocked network and the requests are compared with the
// recorded ones (server/scripts/ai-request-snapshots.json): the OpenAI ones
// must stay exactly as they were before a second provider existed, and the
// Anthropic ones are pinned the same way. Also checks how replies are read.
// No key and no network needed.
//
//   npm run ai-request-test --workspace server            compare
//   npm run ai-request-test --workspace server -- --update   re-record (intended change only)
import { readFileSync, writeFileSync } from "node:fs";

const SNAP = new URL("./ai-request-snapshots.json", import.meta.url);
const update = process.argv.includes("--update");
const PROVIDER = process.env.AI_TEST_PROVIDER_FILE; // only for recording from an old checkout

process.env.PHOTOPRISM_BASE_URL ??= "http://photoprism.invalid";
process.env.LOG_LEVEL ??= "error";
process.env.OPENAI_API_KEY = "test-openai";
process.env.ANTHROPIC_API_KEY = "test-anthropic";

const calls = [];
let reply = () => ({});
globalThis.fetch = async (url, init = {}) => {
  url = String(url);
  if (url.includes("openai.com") || url.includes("anthropic.com")) {
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url, body });
    return new Response(JSON.stringify(reply(url, body)), { status: 200, headers: { "content-type": "application/json" } });
  }
  // PhotoPrism thumbnail
  return new Response(Buffer.from("fakejpeg"), { status: 200, headers: { "content-type": "image/jpeg" } });
};

const text = (t) => ({ choices: [{ message: { content: t } }], output_text: t, content: [{ type: "text", text: t }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } });

const { getProvider } = PROVIDER ? { getProvider: async () => import(PROVIDER) } : await import("../src/ai/index.js");

const common = { language: "German", style: "Plain." };
const stopCtx = { heading: "Malmö", dateRange: "1.–3. Mai", narrative: "Wir waren da.", captions: ["Brücke", "Hafen"], research: "Eine Stadt." };
const history = [
  { role: "assistant", content: "Wie war die Ankunft?" },
  { role: "user", content: "Regnerisch." },
];
const jobs = {
  draftCaption: (p) => p.draftCaption({ photoHash: "a".repeat(40), place: "Malmö", date: "2026-05-01", storyTitle: "Schweden", model: "BALANCED", ...common }),
  researchPlace: (p) => p.researchPlace({ place: "Malmö", storyTitle: "Schweden", dateRange: "Mai 2026", language: "German" }),
  generateInfoCard: (p) => p.generateInfoCard({ placeName: "Turning Torso", context: "Malmö", language: "German" }),
  interviewTurnFirst: (p) => p.interviewTurn({ ...stopCtx, history: [], language: "German", model: "BASIC" }),
  interviewTurn: (p) => p.interviewTurn({ ...stopCtx, history, language: "German", model: "BALANCED" }),
  draftFromInterview: (p) => p.draftFromInterview({ ...stopCtx, history, model: "ADVANCED", ...common }),
  ghostwriterTurn: (p) => p.ghostwriterTurn({ kind: "intro", context: "Trip: X", history, language: "German", model: "BALANCED" }),
  ghostwriterTurnFirst: (p) => p.ghostwriterTurn({ kind: "outro", context: "Trip: X", history: [], language: "German", model: undefined }),
  ghostwriterDraft: (p) => p.ghostwriterDraft({ kind: "infoCard", context: "Place: Y", history, model: "BALANCED", ...common }),
  organizeNotesIntoStory: (p) =>
    p.organizeNotesIntoStory({ storyTitle: "Schweden", stops: [{ id: "s1", heading: "Malmö", dateRange: "Mai", placeNames: ["Turning Torso"], narrative: "", captions: ["Brücke"] }], notesText: "Tag 1 in Malmö.", model: "BALANCED", ...common }),
};
// What each function answers with (so the parsing is exercised too).
const JSON_REPLY = {
  draftFromInterview: '{"narrative":"Text.","pullQuote":null}',
  ghostwriterDraft: '{"summary":"Eine Zusammenfassung."}',
  generateInfoCard: '{"subtitle":"Hochhaus","summary":"Ein Haus.","facts":[{"label":"Höhe","value":"190 m"}],"websiteUrl":"https://example.org"}',
  organizeNotesIntoStory: '{"suggestions":[{"stopId":"s1","narrative":"N.","pullQuote":null}]}',
};

const TIER = { BASIC: "basic", BALANCED: "balanced", ADVANCED: "advanced" };
const results = {};
const failures = [];
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : " " + detail}`);
  if (!ok) failures.push(name);
};

for (const providerId of PROVIDER ? ["openai"] : ["openai", "anthropic"]) {
  const provider = await getProvider(providerId);
  // `model` in the jobs above is a tier word; map it to a concrete id of this provider.
  const pick = (job) => (p) => job(new Proxy(p, { get: (t, k) => (typeof t[k] === "function" ? (a) => t[k]({ ...a, model: a?.model ? modelFor(providerId, TIER[a.model]) : a?.model }) : t[k]) }));
  for (const [name, job] of Object.entries(jobs)) {
    calls.length = 0;
    const key = name.replace(/First$/, "");
    reply = () => text(JSON_REPLY[key] ?? "Antwort.");
    let out;
    try {
      out = await pick(job)(provider);
    } catch (e) {
      out = { error: e.message };
    }
    results[`${providerId}/${name}`] = { calls: structuredClone(calls), out };
  }
}

function modelFor(providerId, tier) {
  const t = { openai: { basic: "gpt-4o-mini", balanced: "gpt-4o", advanced: "gpt-4.1" }, anthropic: { basic: "claude-haiku-5-5", balanced: "claude-sonnet-5-5", advanced: "claude-opus-5-5" } };
  return t[providerId][tier];
}

if (update) {
  writeFileSync(SNAP, JSON.stringify(results, null, 1) + "\n");
  console.log(`recorded ${Object.keys(results).length} cases`);
  process.exit(0);
}

// --- How replies are read (Anthropic) and which provider is used --------------------
if (!PROVIDER) {
  const anthropic = await getProvider("anthropic");
  const blocks = (...b) => ({ content: b, stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } });
  const t = (text) => ({ type: "text", text });
  const run = async (fn, replies) => {
    calls.length = 0;
    let i = 0;
    reply = () => replies[Math.min(i++, replies.length - 1)];
    try {
      return { out: await fn(), calls: structuredClone(calls) };
    } catch (e) {
      return { error: e.message, calls: structuredClone(calls) };
    }
  };

  let r = await run(() => anthropic.researchPlace({ place: "Malmö", storyTitle: "S", dateRange: "Mai", language: "German" }), [
    blocks(t("Ich suche kurz."), { type: "server_tool_use", name: "web_search" }, { type: "web_search_tool_result", content: [] }, t("Malmö liegt in Schonen.")),
  ]);
  check("a researched answer drops the remarks made while searching", r.out === "Malmö liegt in Schonen.", JSON.stringify(r));

  r = await run(() => anthropic.researchPlace({ place: "Malmö", storyTitle: "S", dateRange: "Mai", language: "German" }), [
    { content: [t("")], stop_reason: "pause_turn" },
    blocks(t("Fertig.")),
  ]);
  check("a paused search turn is continued", r.out === "Fertig." && r.calls.length === 2 && r.calls[1].body.messages.length === 2, JSON.stringify(r));

  r = await run(() => anthropic.interviewTurn({ ...stopCtx, history, language: "German", model: "claude-haiku-5-5" }), [blocks(t("Frage?"))]);
  check("a conversation that starts with the assistant gets a user turn first", r.calls[0].body.messages[0].role === "user" && r.calls[0].body.messages.length === 3, JSON.stringify(r.calls[0].body.messages.map((m) => m.role)));
  check("Claude is asked for low effort with room for thinking tokens", r.calls[0].body.output_config?.effort === "low" && r.calls[0].body.max_tokens > 220, JSON.stringify(r.calls[0].body));

  r = await run(() => anthropic.ghostwriterDraft({ kind: "intro", context: "c", history: [], model: "claude-sonnet-5-5" }), [blocks(t('Hier das Ergebnis:\n```json\n{"text": "Hallo"}\n```'))]);
  check("JSON inside a code fence or a sentence is read", r.out?.text === "Hallo", JSON.stringify(r));

  r = await run(() => anthropic.draftCaption({ photoHash: "a".repeat(40), storyTitle: "S", model: "claude-sonnet-5-5" }), [{ content: [], stop_reason: "refusal", stop_details: { type: "refusal", category: "general_harms" } }]);
  check("a declined request is an error that says so", /declined/.test(r.error || ""), JSON.stringify(r));
  r = await run(() => anthropic.draftCaption({ photoHash: "a".repeat(40), storyTitle: "S", model: "claude-sonnet-5-5" }), [blocks()]);
  check("an empty answer is an error, not an empty caption", /no text/.test(r.error || ""), JSON.stringify(r));

  // Model ids of the other provider map to the same level.
  const { resolveModel, isKnownModelId } = await import("../src/ai/models.js");
  check("a stored OpenAI model maps to the same level at Anthropic", resolveModel("anthropic", "gpt-4.1") === "claude-opus-5-5" && resolveModel("openai", "claude-haiku-5-5") === "gpt-4o-mini");
  check("no stored model means the balanced level", resolveModel("anthropic", null) === "claude-sonnet-5-5" && resolveModel("openai", undefined) === "gpt-4o");
  check("only known model ids are accepted for saving", isKnownModelId("gpt-4o") && isKnownModelId("claude-opus-5-5") && !isKnownModelId("gpt-nonsense"));

  const idx = await import("../src/ai/index.js");
  const keys = (o, a) => ((process.env.OPENAI_API_KEY = o ?? ""), (process.env.ANTHROPIC_API_KEY = a ?? ""), delete process.env.AI_PROVIDER);
  keys("k", "k");
  check("with both keys the default is OpenAI (as before) and both are offered", idx.defaultProviderId() === "openai" && idx.describeProviders().providers.length === 2);
  process.env.AI_PROVIDER = "anthropic";
  check("AI_PROVIDER sets the default", idx.defaultProviderId() === "anthropic");
  keys("", "k");
  check("with only an Anthropic key it is the default and the only one offered", idx.defaultProviderId() === "anthropic" && idx.describeProviders().providers.length === 1);
  check("a story that chose a provider without a key falls back to the available one", idx.getProvider("openai") === idx.getProvider("anthropic"));
  keys("", "");
  let threw = false;
  try {
    idx.getProvider(null);
  } catch (e) {
    threw = /OPENAI_API_KEY or ANTHROPIC_API_KEY/.test(e.message);
  }
  check("without any key the error names both variables", threw);
}

const snap = JSON.parse(readFileSync(SNAP, "utf8"));
for (const [k, v] of Object.entries(results)) {
  const same = JSON.stringify(v) === JSON.stringify(snap[k]);
  check(k, same, same ? "" : `\n  got      ${JSON.stringify(v).slice(0, 600)}\n  expected ${String(JSON.stringify(snap[k])).slice(0, 600)}`);
}
for (const k of Object.keys(snap)) if (!(k in results)) check(`${k} still exists`, false);
console.log(failures.length ? `\n${failures.length} check(s) failed.` : "\nAI requests unchanged.");
process.exit(failures.length ? 1 : 0);
