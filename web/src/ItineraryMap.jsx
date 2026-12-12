import { useEffect, useRef } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { useI18n } from "./i18n.jsx";

const stopIcon = (n) =>
  L.divIcon({
    className: "stop-icon",
    html: `<span>${n}</span>`,
    iconSize: [28, 28],
  });

// Popup content as DOM nodes (not an HTML string): place names are user text.
function popupContent(stop, { t, locale }) {
  const root = document.createElement("div");
  const name = document.createElement("strong");
  name.textContent = stop.placeCity || stop.placeLabel || t("unknownPlace");
  root.append(
    name,
    document.createElement("br"),
    new Date(stop.startedAt).toLocaleDateString(locale),
    document.createElement("br"),
    String(t("photosCount", stop.photoCount))
  );
  const thumb = stop.photos[0]?.thumbUrl;
  if (thumb) {
    const box = document.createElement("div");
    const img = document.createElement("img");
    img.src = thumb;
    img.alt = "";
    img.width = 160;
    box.append(img);
    root.append(box);
  }
  return root;
}

export default function ItineraryMap({ stops }) {
  const { t, locale } = useI18n();
  const located = stops.filter((s) => s.lat != null);
  const hasPoints = located.length > 0;
  const containerRef = useRef(null);
  const mapRef = useRef(null);
  const layerRef = useRef(null);

  // One map for as long as there is something to show.
  useEffect(() => {
    if (!hasPoints || !containerRef.current) return undefined;
    const map = L.map(containerRef.current, { zoom: 8, center: [0, 0] });
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap contributors",
    }).addTo(map);
    layerRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;
    return () => {
      map.remove();
      mapRef.current = null;
      layerRef.current = null;
    };
  }, [hasPoints]);

  // The route and its stops.
  useEffect(() => {
    const map = mapRef.current;
    const layer = layerRef.current;
    if (!map || !layer) return;
    const points = stops.filter((s) => s.lat != null).map((s) => [s.lat, s.lng]);
    layer.clearLayers();
    L.polyline(points, { color: "#c8703d", weight: 3, dashArray: "6 8" }).addTo(layer); // ui-rules-ok: Leaflet needs a literal colour
    stops
      .filter((s) => s.lat != null)
      .forEach((s) => {
        L.marker([s.lat, s.lng], { icon: stopIcon(s.index + 1) })
          .bindPopup(() => popupContent(s, { t, locale }))
          .addTo(layer);
      });
    map.fitBounds(points, { padding: [40, 40] });
  }, [stops, t, locale, hasPoints]);

  if (!hasPoints) return <div className="map-empty">{t("noGeotagged")}</div>;
  return <div ref={containerRef} className="itinerary-map" />;
}
