// Tells the server about things that help to reproduce a user's problem
// (shown in the server log as `client event=...`). Fire and forget; ids and
// counts only, never story text.
export function logClient(event, storyId, data) {
  try {
    fetch("/api/client-log", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ event, story: storyId, data }),
      keepalive: true,
    }).catch(() => {});
  } catch {
    /* logging must never break the editor */
  }
}
