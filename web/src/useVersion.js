import { useEffect, useState } from "react";

// The running build ({ version, commit }), or null while unknown. Fetched once.
let versionPromise = null;
const loadVersion = () => (versionPromise ??= fetch("/api/version").then((r) => (r.ok ? r.json() : null)).catch(() => null));

// True once the server runs a different build than the one this page was
// loaded with (a deployment while the tab stayed open). The page then still
// runs the old editor code against new server output, and some buttons in the
// book preview silently do nothing. Checked every minute and when the tab
// comes back into view.
export function useNewVersionAvailable() {
  const [stale, setStale] = useState(false);
  useEffect(() => {
    let first = null;
    const check = async () => {
      try {
        const r = await fetch("/api/version", { cache: "no-store" });
        const v = r.ok ? (await r.json()).commit : null;
        if (!v) return;
        if (first === null) first = v;
        else if (v !== first) setStale(true);
      } catch {
        /* offline: try again later */
      }
    };
    check();
    const timer = setInterval(check, 60_000);
    const onVisible = () => document.visibilityState === "visible" && check();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);
  return stale;
}

export function useVersion() {
  const [version, setVersion] = useState(null);
  useEffect(() => {
    let alive = true;
    loadVersion().then((v) => alive && setVersion(v));
    return () => {
      alive = false;
    };
  }, []);
  return version;
}
