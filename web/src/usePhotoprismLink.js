import { useEffect, useState } from "react";

// A photo's page in PhotoPrism (opens its library filtered to that photo),
// or null while unknown. The address comes from the server once per page load.
let prefixPromise = null;
const loadPrefix = () => (prefixPromise ??= fetch("/api/photoprism-link").then((r) => (r.ok ? r.json() : null)).then((d) => d?.prefix || null).catch(() => null));

export function usePhotoprismLink() {
  const [prefix, setPrefix] = useState(null);
  useEffect(() => {
    let alive = true;
    loadPrefix().then((p) => alive && setPrefix(p));
    return () => {
      alive = false;
    };
  }, []);
  return (photo) => (prefix && photo?.photoUid ? prefix + encodeURIComponent(photo.photoUid) : null);
}
