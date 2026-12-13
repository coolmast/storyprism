import { useEffect, useState } from "react";

// The running build ({ version, commit }), or null while unknown. Fetched once.
let versionPromise = null;
const loadVersion = () => (versionPromise ??= fetch("/api/version").then((r) => (r.ok ? r.json() : null)).catch(() => null));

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
