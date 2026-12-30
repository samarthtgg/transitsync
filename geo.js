// geo.js — small geospatial helpers for route progress and ETA.
const EARTH_R = 6371000;
const rad = (deg) => (deg * Math.PI) / 180;

export function haversine(a, b) {
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_R * Math.asin(Math.sqrt(s));
}

// Build a route object with cumulative distance for every polyline point.
export function buildRoute(polyline) {
  const pts = polyline.map(([lat, lng]) => ({ lat, lng }));
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + haversine(pts[i - 1], pts[i]));
  return { pts, cum, length: cum[cum.length - 1] };
}

// Position on the route at a given distance (metres) from the start.
export function pointAt(route, distM) {
  const { pts, cum, length } = route;
  const d = Math.max(0, Math.min(length, distM));
  let lo = 0;
  let hi = cum.length - 1;
  while (lo < hi - 1) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] <= d) lo = mid;
    else hi = mid;
  }
  const segLen = cum[hi] - cum[lo];
  const t = segLen > 0 ? (d - cum[lo]) / segLen : 0;
  return {
    lat: pts[lo].lat + (pts[hi].lat - pts[lo].lat) * t,
    lng: pts[lo].lng + (pts[hi].lng - pts[lo].lng) * t,
  };
}

// Snap a point (for example a GPS ping) to the route.
// Returns the distance along the route (metres) of the nearest point.
export function projectPoint(route, lat, lng) {
  const { pts, cum } = route;
  const cosLat = Math.cos(rad(lat));
  const xy = (p) => ({
    x: rad(p.lng - lng) * EARTH_R * cosLat,
    y: rad(p.lat - lat) * EARTH_R,
  });
  let best = { distM: 0, off: Infinity };
  for (let i = 0; i < pts.length - 1; i++) {
    const a = xy(pts[i]);
    const b = xy(pts[i + 1]);
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    let t = len2 > 0 ? (-a.x * dx - a.y * dy) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    const off = Math.hypot(a.x + t * dx, a.y + t * dy);
    if (off < best.off) best = { distM: cum[i] + t * (cum[i + 1] - cum[i]), off };
  }
  return best.distM;
}

export function stopDistances(route, stops) {
  return stops.map((s) => projectPoint(route, s.lat, s.lng));
}
