// Shared browser-geolocation + distance helpers — used both for
// "route from my current location" (leads-explorer.tsx) and door-knock
// location verification (lead-detail-panel.tsx), so the exact same
// getCurrentPosition behavior/timeout/error copy is reused instead of
// diverging between the two call sites.
// maxAgeMs: accept a reading the phone already has from the last N ms
// instead of waiting for a brand-new GPS fix (0 = always a new fix, the
// default). The leads map tracks location continuously, so a recent
// reading is usually there and comes back instantly.
export function getCurrentLocation({ maxAgeMs = 0 }: { maxAgeMs?: number } = {}): Promise<{ lat: number; lng: number }> {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error("Geolocation isn't supported by this browser."));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
      (err) => reject(new Error(locationErrorMessage(err))),
      { enableHighAccuracy: true, timeout: 10000, maximumAge: maxAgeMs }
    );
  });
}

// The browser's own error text is technical ("User denied Geolocation"),
// so each kind of failure gets a plain explanation of how to fix it.
export function locationErrorMessage(err: GeolocationPositionError): string {
  switch (err.code) {
    case err.PERMISSION_DENIED:
      return "Location is blocked for this site. On iPhone: Settings > Privacy & Security > Location Services > Safari Websites > While Using the App, then reload. On Android: tap the icon left of the address bar > Permissions > Location > Allow.";
    case err.POSITION_UNAVAILABLE:
      return "Your phone couldn't find its location. Check that Location Services is on, then try again.";
    case err.TIMEOUT:
      return "Finding your location is taking too long. Move somewhere with better signal and try again.";
    default:
      return "Couldn't get your location. Allow location access and try again.";
  }
}

// Continuous location tracking — backs the Leads map's live "where am I"
// dot, so a rep doesn't have to tap "center on me" every time to see
// their own position, and that button can just pan to the latest known
// fix instead of re-requesting location on every tap. Separate from
// getCurrentLocation above: callers that need a precise one-off fix for
// a specific action (building a route, verifying a door knock) should
// keep using that instead of a possibly-few-seconds-stale watched
// position. Returns an unsubscribe function.
export function watchLocation(
  onUpdate: (loc: { lat: number; lng: number }) => void,
  onError: (message: string) => void
): () => void {
  if (!navigator.geolocation) {
    onError("Geolocation isn't supported by this browser.");
    return () => {};
  }
  const watchId = navigator.geolocation.watchPosition(
    (pos) => onUpdate({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
    (err) => onError(locationErrorMessage(err)),
    { enableHighAccuracy: true, maximumAge: 5000, timeout: 10000 }
  );
  return () => navigator.geolocation.clearWatch(watchId);
}

// Same URL shape as the per-stop turn-by-turn handoff in
// route-result-panel.tsx (destination-only, no origin — both Apple's and
// Google's directions URLs default to the device's current location when
// none is given). Generalized here so any address (not just a route
// stop) can build the same links. Falls back to a free-text address
// string when a lead hasn't been geocoded yet — both Apple and Google's
// URL schemes accept either a "lat,lng" pair or a plain address for
// their destination param.
export function buildAppleMapsUrl(destination: string): string {
  const params = new URLSearchParams({ daddr: destination, dirflg: "d" });
  return `https://maps.apple.com/?${params.toString()}`;
}

export function buildGoogleMapsUrl(destination: string): string {
  const params = new URLSearchParams({ api: "1", destination, travelmode: "driving" });
  return `https://www.google.com/maps/dir/?${params.toString()}`;
}

// Haversine, in feet — mirrors the server-side compute_door_knock_verification
// trigger's own formula exactly (schema.sql) so the client-side "too far"
// toast and the server's authoritative verified/distance_ft agree. This is
// only ever used for the immediate, non-blocking UI notice; the DB trigger
// is the real system of record and always recomputes from scratch server-side.
export function distanceFeet(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R_FEET = 20903520; // earth radius in feet
  const toRad = (d: number) => (d * Math.PI) / 180;
  return (
    2 *
    R_FEET *
    Math.asin(
      Math.sqrt(
        Math.sin(toRad(lat2 - lat1) / 2) ** 2 +
          Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(toRad(lng2 - lng1) / 2) ** 2
      )
    )
  );
}
