"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Map, { Source, Layer, Marker, type MapRef, type MapMouseEvent } from "react-map-gl/mapbox";
import type { CircleLayerSpecification, SymbolLayerSpecification, GeoJSONSource, Map as MapboxMap } from "mapbox-gl";
import "mapbox-gl/dist/mapbox-gl.css";
import { Button } from "@/components/ui/button";
import { cn } from "@/components/ui/cn";
import { getCurrentLocation, watchLocation } from "@/lib/geo";
import { useDuoScreen } from "@/lib/use-duo-screen";
import { findClosestTapTarget, isTapGesture, TOUCH_TAP_REACH_PX } from "@/lib/map-tap-target";
import type { Disposition, Lead } from "./types";
import type { SpecialList } from "@/lib/special-lists";
import { STAR_PATH } from "./star-icon";

const STREETS_STYLE = "mapbox://styles/mapbox/streets-v12";
const SATELLITE_STYLE = "mapbox://styles/mapbox/satellite-streets-v12";

const DEFAULT_COLOR = "#6B7280";
const FALLBACK_CENTER = { lat: 39.8283, lng: -98.5795 }; // center of contiguous US

const VIEWPORT_STORAGE_KEY = "leads-map-viewport-v1";
const SATELLITE_STORAGE_KEY = "leads-map-satellite-v1";

type SavedViewport = { longitude: number; latitude: number; zoom: number };

function readSavedSatellite(): boolean {
  try {
    return localStorage.getItem(SATELLITE_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

// Read once at mount (initialViewState is by definition only ever
// applied once, at mount) — a pure read-on-mount/write-on-settle side
// channel; the map itself stays fully uncontrolled otherwise, no React
// state tracks the live camera position.
function readSavedViewport(): SavedViewport | null {
  try {
    const raw = localStorage.getItem(VIEWPORT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (
      typeof parsed.longitude === "number" &&
      typeof parsed.latitude === "number" &&
      typeof parsed.zoom === "number"
    ) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

// The zoom level beyond which clustering stops entirely and every pin
// always shows individually — the one of Mapbox's two clustering knobs
// (the other being clusterRadius, left fixed) that actually matches "I
// don't want to have to zoom in so much to see individual leads."
// Per-device preference (like the viewport above), not an org-wide
// setting — purely a display preference with zero effect on which leads
// anyone can see, so there's no reason for it to be anything but local.
const DEFAULT_CLUSTER_MAX_ZOOM = 14;
const CLUSTER_MAX_ZOOM_STORAGE_KEY = "leads-map-cluster-max-zoom-v1";
const CLUSTER_MAX_ZOOM_MIN = 10;
const CLUSTER_MAX_ZOOM_MAX = 18;

function readSavedClusterMaxZoom(): number {
  try {
    const raw = localStorage.getItem(CLUSTER_MAX_ZOOM_STORAGE_KEY);
    if (!raw) return DEFAULT_CLUSTER_MAX_ZOOM;
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed >= CLUSTER_MAX_ZOOM_MIN && parsed <= CLUSTER_MAX_ZOOM_MAX) {
      return parsed;
    }
    return DEFAULT_CLUSTER_MAX_ZOOM;
  } catch {
    return DEFAULT_CLUSTER_MAX_ZOOM;
  }
}

type LocatedLead = Lead & { lat: number; lng: number };

// Visible circle sizes in pixels, shared by the map layers below and the
// touch tap handling, which measures from each circle's visible edge.
const PIN_RADIUS = 11;
const CLUSTER_RADIUS_SMALL = 16;
const CLUSTER_RADIUS_MEDIUM = 20;
const CLUSTER_RADIUS_LARGE = 26;
const CIRCLE_STROKE_WIDTH = 2.5;
const SELECTED_PIN_RADIUS = 14;
const SELECTED_STROKE_WIDTH = 2;
const TOUCH_TAP_SEARCH_PX = CLUSTER_RADIUS_LARGE + CIRCLE_STROKE_WIDTH + TOUCH_TAP_REACH_PX;
// How long after a touch tap the browser's own click for it is ignored.
const LATE_CLICK_WINDOW_MS = 1000;

function visibleRadius(properties: Record<string, unknown> | null): number {
  if (Number(properties?.routeOrder) > 0) return SELECTED_PIN_RADIUS + SELECTED_STROKE_WIDTH;
  if (!properties?.cluster) return PIN_RADIUS + CIRCLE_STROKE_WIDTH;
  const count = properties.point_count as number;
  const radius = count >= 50 ? CLUSTER_RADIUS_LARGE : count >= 10 ? CLUSTER_RADIUS_MEDIUM : CLUSTER_RADIUS_SMALL;
  return radius + CIRCLE_STROKE_WIDTH;
}

// mapbox-gl's own GeoJSONFeature type and the ambient GeoJSON.Feature type it
// extends don't resolve cleanly together here (a known friction point with this
// library's types), so this is a minimal local shape for what's read below.
type TappedFeature = {
  properties: Record<string, unknown> | null;
  geometry: { type: string; coordinates: [number, number] };
};

const TAP_LAYERS = ["clusters", "unclustered-point", "special-point"];
const ROUTE_TAP_LAYERS = ["route-point", "route-special-point", "route-selected-point"];

// On touch screens, finds the closest pin or cluster around a tap. A mouse
// click keeps Mapbox's exact hit on the circle.
function findTouchTarget(map: MapboxMap, point: { x: number; y: number }, layers: string[]): TappedFeature | null {
  const nearby = map.queryRenderedFeatures(
    [
      [point.x - TOUCH_TAP_SEARCH_PX, point.y - TOUCH_TAP_SEARCH_PX],
      [point.x + TOUCH_TAP_SEARCH_PX, point.y + TOUCH_TAP_SEARCH_PX],
    ],
    { layers }
  ) as unknown as TappedFeature[];
  return findClosestTapTarget(
    point.x,
    point.y,
    nearby.map((feature) => {
      const { x, y } = map.project(feature.geometry.coordinates);
      return { target: feature, x, y, radius: visibleRadius(feature.properties) };
    })
  );
}

// Mapbox's own GeoJSON clustering (GPU-rendered circle/symbol layers) is
// what actually gives the smooth, native-feeling pan/zoom/cluster-expand
// behavior — chosen specifically over hand-rolled clustering (like the
// grid-bucketing approach built for iOS, since MapKit has no native
// clustering either) because Mapbox GL JS does have real clustering
// support, so there's no reason to reimplement it manually here. Select
// mode (route building) uses its own unclustered source — see
// ROUTE_LAYERS.
const CLUSTER_LAYER: CircleLayerSpecification = {
  id: "clusters",
  type: "circle",
  source: "leads",
  filter: ["has", "point_count"],
  paint: {
    "circle-color": "#2563eb",
    "circle-radius": ["step", ["get", "point_count"], CLUSTER_RADIUS_SMALL, 10, CLUSTER_RADIUS_MEDIUM, 50, CLUSTER_RADIUS_LARGE],
    "circle-stroke-width": CIRCLE_STROKE_WIDTH,
    "circle-stroke-color": "#ffffff",
  },
};

const CLUSTER_COUNT_LAYER: SymbolLayerSpecification = {
  id: "cluster-count",
  type: "symbol",
  source: "leads",
  filter: ["has", "point_count"],
  layout: {
    "text-field": ["get", "point_count_abbreviated"],
    "text-size": 13,
    "text-font": ["DIN Pro Bold", "Arial Unicode MS Bold"],
  },
  paint: {
    "text-color": "#ffffff",
  },
};

const UNCLUSTERED_LAYER: CircleLayerSpecification = {
  id: "unclustered-point",
  type: "circle",
  source: "leads",
  filter: ["all", ["!", ["has", "point_count"]], ["!", ["get", "isSpecial"]]],
  paint: {
    "circle-color": ["get", "color"],
    "circle-radius": PIN_RADIUS,
    "circle-stroke-width": CIRCLE_STROKE_WIDTH,
    // Manual leads get a dark stroke instead of white — a true dashed
    // stroke isn't supported on Mapbox circle layers (only line layers),
    // so this is the closest equivalent distinguisher within a GPU
    // circle layer's actual capabilities.
    "circle-stroke-color": ["case", ["get", "isManual"], "#000000", "#ffffff"],
  },
};

// Special list leads (Tempo CSC etc.) are stars in their list's color
// instead of circles. Each color's star image is drawn on demand — see
// handleStyleImageMissing.
const STAR_IMAGE_PREFIX = "special-star-";
const STAR_ICON_PX = 30;
const STAR_IMAGE_PIXEL_RATIO = 2;

const SPECIAL_LAYER: SymbolLayerSpecification = {
  id: "special-point",
  type: "symbol",
  source: "leads",
  filter: ["all", ["!", ["has", "point_count"]], ["get", "isSpecial"]],
  layout: {
    "icon-image": ["concat", STAR_IMAGE_PREFIX, ["get", "color"]],
    "icon-allow-overlap": true,
    "icon-ignore-placement": true,
  },
};

// Route building: every lead as its own pin (no clusters, so any one can
// be picked), with picked ones drawn as black badges numbered in pick
// order. GPU layers, not one React <Marker> per lead — a rep can see
// thousands of leads, and that many DOM markers dropped panning to a few
// frames a second on a throttled phone-sized test.
const ROUTE_LAYERS: (CircleLayerSpecification | SymbolLayerSpecification)[] = [
  {
    id: "route-point",
    type: "circle",
    source: "route-leads",
    filter: ["all", ["==", ["get", "routeOrder"], 0], ["!", ["get", "isSpecial"]]],
    paint: {
      "circle-color": ["get", "color"],
      "circle-radius": PIN_RADIUS,
      "circle-stroke-width": CIRCLE_STROKE_WIDTH,
      "circle-stroke-color": ["case", ["get", "isManual"], "#000000", "#ffffff"],
    },
  },
  {
    id: "route-special-point",
    type: "symbol",
    source: "route-leads",
    filter: ["all", ["==", ["get", "routeOrder"], 0], ["get", "isSpecial"]],
    layout: {
      "icon-image": ["concat", STAR_IMAGE_PREFIX, ["get", "color"]],
      "icon-allow-overlap": true,
      "icon-ignore-placement": true,
    },
  },
  {
    id: "route-selected-point",
    type: "circle",
    source: "route-leads",
    filter: [">", ["get", "routeOrder"], 0],
    paint: {
      "circle-color": "#000000",
      "circle-radius": SELECTED_PIN_RADIUS,
      "circle-stroke-width": SELECTED_STROKE_WIDTH,
      "circle-stroke-color": "#ffffff",
    },
  },
  {
    id: "route-selected-order",
    type: "symbol",
    source: "route-leads",
    filter: [">", ["get", "routeOrder"], 0],
    layout: {
      "text-field": ["to-string", ["get", "routeOrder"]],
      "text-size": 12,
      "text-font": ["DIN Pro Bold", "Arial Unicode MS Bold"],
      "text-allow-overlap": true,
      "text-ignore-placement": true,
    },
    paint: { "text-color": "#ffffff" },
  },
];

function drawStarImage(color: string) {
  const size = STAR_ICON_PX * STAR_IMAGE_PIXEL_RATIO;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  ctx.scale(size / 24, size / 24);
  const star = new Path2D(STAR_PATH);
  ctx.lineJoin = "round";
  ctx.lineWidth = 2.4;
  ctx.strokeStyle = "#ffffff";
  ctx.stroke(star);
  ctx.fillStyle = color;
  ctx.fill(star);
  return ctx.getImageData(0, 0, size, size);
}

// Same filter as UNCLUSTERED_LAYER (only individual, not-yet-clustered
// pins), so labels only ever show once zoomed in enough that a pin
// represents exactly one lead — never on a cluster bubble, where a
// single disposition name wouldn't mean anything. White halo (not a
// dark-mode variant) since this renders on the map's own tile imagery,
// not the page's CSS — needs to stay legible against whatever's under it
// regardless of the site's light/dark theme.
const UNCLUSTERED_LABEL_LAYER: SymbolLayerSpecification = {
  id: "unclustered-label",
  type: "symbol",
  source: "leads",
  filter: ["!", ["has", "point_count"]],
  layout: {
    "text-field": ["get", "dispositionName"],
    "text-size": 11,
    "text-font": ["DIN Pro Medium", "Arial Unicode MS Regular"],
    "text-offset": [0, 1.3],
    "text-anchor": "top",
    "text-max-width": 8,
  },
  paint: {
    "text-color": "#1f2937",
    "text-halo-color": "#ffffff",
    "text-halo-width": 1.4,
  },
};

export function LeadsMap({
  leads,
  dispositionById,
  specialListById,
  apiKey,
  selectMode,
  selectedLeadIds,
  onSelectLead,
  onTogglePin,
  focusLeadId,
  fixLocationLead,
  onConfirmFixLocation,
  onCancelFixLocation,
  onConfirmNewPin,
}: {
  leads: Lead[];
  dispositionById: Map<string, Disposition>;
  specialListById: Map<string, SpecialList>;
  apiKey: string;
  selectMode: boolean;
  selectedLeadIds: string[];
  onSelectLead: (leadId: string) => void;
  onTogglePin: (leadId: string) => void;
  // Deep-link support ("Go to Lead" from an appointment) — flies the map
  // to this lead once, instead of the default center-of-all-leads view.
  focusLeadId?: string | null;
  // "Fix Location" — triggered from the Lead Detail Panel (a sibling,
  // not a child of this component), so unlike new-pin placement below
  // this has to be parent-owned state, threaded down as a prop.
  fixLocationLead?: Lead | null;
  onConfirmFixLocation?: (leadId: string, lat: number, lng: number) => void;
  onCancelFixLocation?: () => void;
  // New-pin placement is triggered by this component's own control-stack
  // button, so start/cancel stay fully local — only the final confirmed
  // point needs to bubble up, for leads-explorer.tsx to reverse-geocode
  // and open the Add Lead modal with it.
  onConfirmNewPin?: (lat: number, lng: number) => void;
}) {
  const isDuo = useDuoScreen();
  const mapRef = useRef<MapRef>(null);
  const lastTouchTapAtRef = useRef(0);
  // Mapbox failures (bad token, network/adblock-blocked tile requests,
  // WebGL context loss) otherwise fail silently into a blank canvas with
  // nothing in the UI explaining why — this surfaces whatever Mapbox
  // itself reports instead of leaving that a total mystery next time.
  const [mapError, setMapError] = useState<string | null>(null);
  // Every page mounts inside template.tsx's page-fade-in wrapper (a CSS
  // opacity keyframe animation on the page's outer container, added this
  // session). Safari has a known bug where a WebGL canvas created while
  // an ancestor's opacity is still animating can composite as
  // permanently blank afterward — no JS/network error, since it's a
  // paint bug, not something Mapbox's own error events would ever see.
  // Delaying Map creation until just after that 0.18s animation finishes
  // sidesteps it entirely.
  const [readyToMount, setReadyToMount] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setReadyToMount(true), 220);
    return () => clearTimeout(t);
  }, []);

  // Backstop for any other way the map can end up permanently blank with
  // no error (stuck WebGL context, a swallowed failure, whatever the
  // fade-in isn't) — if 'load' hasn't fired a few seconds after mounting,
  // offer a retry that fully remounts the Map via a fresh key, rather
  // than leaving a dead end with no way to recover short of reloading
  // the whole page.
  const [loaded, setLoaded] = useState(false);
  const [stuck, setStuck] = useState(false);
  const [remountKey, setRemountKey] = useState(0);
  const [savedViewport] = useState(() => readSavedViewport());

  // "Committed" value drives the actual map (via the Source's key, see
  // below — react-map-gl's <Source> only re-applies the `data` prop on
  // change, never cluster config, so changing clusterMaxZoom requires an
  // actual remount of the source, not just a prop update). "Draft" is
  // the slider's own live position while dragging, so the number shown
  // updates smoothly without triggering a remount on every tick — only
  // committed (and the map re-clustered) once the drag ends.
  const [clusterMaxZoom, setClusterMaxZoom] = useState(() => readSavedClusterMaxZoom());
  const [clusterMaxZoomDraft, setClusterMaxZoomDraft] = useState(clusterMaxZoom);
  const [showClusterPanel, setShowClusterPanel] = useState(false);
  const clusterPanelRef = useRef<HTMLDivElement>(null);

  // Click-outside-to-close, same pattern as WidgetCustomizeMenu/
  // DispositionSelect elsewhere in the app.
  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (clusterPanelRef.current && !clusterPanelRef.current.contains(e.target as Node)) {
        setShowClusterPanel(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  function commitClusterMaxZoom(next: number) {
    setClusterMaxZoom(next);
    setClusterMaxZoomDraft(next);
    try {
      localStorage.setItem(CLUSTER_MAX_ZOOM_STORAGE_KEY, String(next));
    } catch {
      // Quota/private-mode — preference just won't persist.
    }
  }

  function handleResetClusterMaxZoom() {
    setClusterMaxZoom(DEFAULT_CLUSTER_MAX_ZOOM);
    setClusterMaxZoomDraft(DEFAULT_CLUSTER_MAX_ZOOM);
    try {
      localStorage.removeItem(CLUSTER_MAX_ZOOM_STORAGE_KEY);
    } catch {
      // Quota/private-mode — nothing to clean up.
    }
  }

  const handleMoveEnd = useCallback((e: { viewState: SavedViewport }) => {
    try {
      localStorage.setItem(
        VIEWPORT_STORAGE_KEY,
        JSON.stringify({
          longitude: e.viewState.longitude,
          latitude: e.viewState.latitude,
          zoom: e.viewState.zoom,
        })
      );
    } catch {
      // Quota/private-mode — viewport just won't persist.
    }
  }, []);
  const [satellite, setSatellite] = useState(() => readSavedSatellite());

  function handleToggleSatellite() {
    setSatellite((s) => {
      const next = !s;
      try {
        if (next) {
          localStorage.setItem(SATELLITE_STORAGE_KEY, "1");
        } else {
          localStorage.removeItem(SATELLITE_STORAGE_KEY);
        }
      } catch {
        // Quota/private-mode — satellite toggle just won't persist.
      }
      return next;
    });
  }

  const [myLocation, setMyLocation] = useState<{ lat: number; lng: number } | null>(null);
  const [locationError, setLocationError] = useState<string | null>(null);
  // Set when a tap on "center on me" couldn't get a location, so the reason
  // shows on screen instead of only in a tooltip phones never display.
  const [locationNotice, setLocationNotice] = useState<string | null>(null);
  const [locating, setLocating] = useState(false);

  // Continuous tracking while the map is mounted — gives a live "where am
  // I" dot (like MapKit's built-in blue dot) without the rep needing to
  // tap "center on me" every time, and lets that button just pan to the
  // latest known fix instead of re-requesting location on every tap.
  // Scoped to this component's lifetime: stops automatically when the map
  // unmounts (switching to List view, or leaving the Leads page), the
  // same foreground-only scope as every other location use in this app.
  useEffect(() => {
    return watchLocation(
      (loc) => {
        setMyLocation(loc);
        setLocationError(null);
      },
      (message) => setLocationError(message)
    );
  }, []);

  useEffect(() => {
    if (!readyToMount || loaded) return;
    const t = setTimeout(() => setStuck(true), 6000);
    return () => clearTimeout(t);
  }, [readyToMount, loaded, remountKey]);

  const locatedLeads = useMemo(
    () => leads.filter((l): l is LocatedLead => l.lat != null && l.lng != null),
    [leads]
  );

  // Fly to a deep-linked lead exactly once, after the map has actually
  // loaded (mapRef.current is null before then). A ref (not state) tracks
  // which id we've already flown to, so this doesn't refire on every
  // unrelated re-render/data refresh while the same lead stays focused.
  const flownToFocusRef = useRef<string | null>(null);
  useEffect(() => {
    if (!loaded || !focusLeadId || flownToFocusRef.current === focusLeadId) return;
    const target = locatedLeads.find((l) => l.id === focusLeadId);
    if (!target) return;
    flownToFocusRef.current = focusLeadId;
    mapRef.current?.getMap().flyTo({ center: [target.lng, target.lat], zoom: 15, duration: 800 });
  }, [loaded, focusLeadId, locatedLeads]);

  const center = useMemo(() => {
    if (locatedLeads.length === 0) return FALLBACK_CENTER;
    const sum = locatedLeads.reduce(
      (acc, l) => ({ lat: acc.lat + l.lat, lng: acc.lng + l.lng }),
      { lat: 0, lng: 0 }
    );
    return { lat: sum.lat / locatedLeads.length, lng: sum.lng / locatedLeads.length };
  }, [locatedLeads]);

  // Drives both "drop a new pin" and "fix an existing pin's location" —
  // mutually exclusive, never active at once. newPinCenter non-null
  // means the former; fixLocationLead non-null (a prop) means the
  // latter. dragOverride holds wherever the user has since dragged it
  // to, reset back to null whenever the thing being staged changes
  // (new-pin vs. which lead) — both derived from plain props/state
  // during render, no ref reads or effects needed.
  const [newPinCenter, setNewPinCenter] = useState<{ lat: number; lng: number } | null>(null);
  const [dragOverride, setDragOverride] = useState<{ lat: number; lng: number } | null>(null);
  const isPlacingNewPin = newPinCenter != null;

  const stagingKey = isPlacingNewPin ? "new" : fixLocationLead ? `fix:${fixLocationLead.id}` : null;
  const [lastStagingKey, setLastStagingKey] = useState<string | null>(null);
  if (stagingKey !== lastStagingKey) {
    setLastStagingKey(stagingKey);
    setDragOverride(null);
  }

  const stagingBasePosition = isPlacingNewPin
    ? newPinCenter
    : fixLocationLead
      ? fixLocationLead.lat != null && fixLocationLead.lng != null
        ? { lat: fixLocationLead.lat, lng: fixLocationLead.lng }
        // No coordinates yet (geocoding never succeeded) — the centroid
        // of this viewer's other leads is at least in the right general
        // area to start dragging from, unlike the contiguous-US fallback.
        : center
      : null;
  const stagingPosition = dragOverride ?? stagingBasePosition;
  const isStaging = stagingPosition != null;

  function handleStartPlacingNewPin() {
    const mapCenter = mapRef.current?.getMap()?.getCenter();
    setNewPinCenter(mapCenter ? { lat: mapCenter.lat, lng: mapCenter.lng } : center);
  }

  function handleCancelStaging() {
    setNewPinCenter(null);
    setDragOverride(null);
    if (fixLocationLead) onCancelFixLocation?.();
  }

  function handleConfirmStaging() {
    if (!stagingPosition) return;
    if (fixLocationLead) {
      onConfirmFixLocation?.(fixLocationLead.id, stagingPosition.lat, stagingPosition.lng);
    } else {
      onConfirmNewPin?.(stagingPosition.lat, stagingPosition.lng);
    }
    setNewPinCenter(null);
    setDragOverride(null);
  }

  const geojson = useMemo(
    () => ({
      type: "FeatureCollection" as const,
      features: locatedLeads.map((lead) => {
        const disposition = lead.disposition_id ? dispositionById.get(lead.disposition_id) : undefined;
        const specialList = lead.special_list_id ? specialListById.get(lead.special_list_id) : undefined;
        return {
          type: "Feature" as const,
          properties: {
            leadId: lead.id,
            isSpecial: specialList != null,
            // A special lead's main status is its list; the sub-dispo
            // goes on the label's second line.
            color: specialList ? specialList.color : (disposition?.color ?? DEFAULT_COLOR),
            isManual: lead.is_manual,
            dispositionName: specialList
              ? [specialList.name, disposition?.name].filter(Boolean).join("\n")
              : (disposition?.name ?? "No Status"),
          },
          geometry: { type: "Point" as const, coordinates: [lead.lng, lead.lat] },
        };
      }),
    }),
    [locatedLeads, dispositionById, specialListById]
  );

  // Route building's pins, with each picked lead's 1-based pick order
  // (0 = not picked). Picked leads go last so their badges draw on top.
  const routeGeojson = useMemo(() => {
    if (!selectMode) return null;
    const order = new globalThis.Map(selectedLeadIds.map((id, i) => [id, i + 1]));
    const features = geojson.features.map((f) => ({
      ...f,
      properties: { ...f.properties, routeOrder: order.get(f.properties.leadId) ?? 0 },
    }));
    features.sort((a, b) => a.properties.routeOrder - b.properties.routeOrder);
    return { type: "FeatureCollection" as const, features };
  }, [selectMode, selectedLeadIds, geojson]);

  const activateFeature = useCallback(
    (feature: TappedFeature, map: MapboxMap) => {
      if (feature.properties?.cluster) {
        const source = map.getSource("leads") as GeoJSONSource | undefined;
        const clusterId = feature.properties.cluster_id as number;
        source?.getClusterExpansionZoom(clusterId, (err, zoom) => {
          if (err || feature.geometry.type !== "Point") return;
          map.easeTo({
            center: feature.geometry.coordinates,
            zoom: zoom ?? map.getZoom() + 2,
            duration: 400,
          });
        });
        return;
      }

      const leadId = feature.properties?.leadId as string | undefined;
      if (!leadId) return;
      if (selectMode) onTogglePin(leadId);
      else onSelectLead(leadId);
    },
    [selectMode, onSelectLead, onTogglePin]
  );

  // Mouse clicks only. Touch taps are handled in the effect below.
  const handleClick = useCallback(
    (e: MapMouseEvent) => {
      const map = mapRef.current?.getMap();
      if (!map) return;
      const isTouch = window.matchMedia("(pointer: coarse)").matches;
      if (isTouch && Date.now() - lastTouchTapAtRef.current < LATE_CLICK_WINDOW_MS) return;
      const feature = isTouch
        ? findTouchTarget(map, e.point, selectMode ? ROUTE_TAP_LAYERS : TAP_LAYERS)
        : (e.features?.[0] as TappedFeature | undefined);
      if (feature) activateFeature(feature, map);
    },
    [activateFeature, selectMode]
  );

  // On a real iPhone Duo, Mapbox's click event often never ran for a perfectly
  // still tap on a pin, so touch screens read the tap from the touch events
  // themselves. Listens on the canvas so the dragged staging marker keeps its
  // own touches.
  useEffect(() => {
    if (!loaded || isStaging || !window.matchMedia("(pointer: coarse)").matches) return;
    const tapLayers = selectMode ? ROUTE_TAP_LAYERS : TAP_LAYERS;
    const map = mapRef.current?.getMap();
    if (!map) return;
    const canvas = map.getCanvas();
    let gesture: { x: number; y: number; at: number; movedPx: number; maxFingers: number } | null = null;

    const pointIn = (touch: Touch) => {
      const rect = canvas.getBoundingClientRect();
      return { x: touch.clientX - rect.left, y: touch.clientY - rect.top };
    };

    function onTouchStart(e: TouchEvent) {
      if (gesture) {
        gesture.maxFingers = Math.max(gesture.maxFingers, e.touches.length);
        return;
      }
      gesture = { ...pointIn(e.touches[0]), at: performance.now(), movedPx: 0, maxFingers: e.touches.length };
    }

    function onTouchMove(e: TouchEvent) {
      if (!gesture) return;
      const point = pointIn(e.touches[0]);
      gesture.movedPx = Math.max(gesture.movedPx, Math.hypot(point.x - gesture.x, point.y - gesture.y));
      gesture.maxFingers = Math.max(gesture.maxFingers, e.touches.length);
    }

    function onTouchEnd(e: TouchEvent) {
      if (!gesture || e.touches.length > 0) return;
      const finished = gesture;
      gesture = null;
      if (!isTapGesture({ ...finished, heldMs: performance.now() - finished.at })) return;

      lastTouchTapAtRef.current = Date.now();
      const feature = findTouchTarget(map!, pointIn(e.changedTouches[0]), tapLayers);
      if (!feature) return;
      // Stops the browser's own click from landing on the panel that's about to
      // open under the finger, which would close it again.
      if (e.cancelable) e.preventDefault();
      activateFeature(feature, map!);
    }

    function onTouchCancel() {
      gesture = null;
    }

    canvas.addEventListener("touchstart", onTouchStart, { passive: true });
    canvas.addEventListener("touchmove", onTouchMove, { passive: true });
    canvas.addEventListener("touchend", onTouchEnd, { passive: false });
    canvas.addEventListener("touchcancel", onTouchCancel, { passive: true });
    return () => {
      canvas.removeEventListener("touchstart", onTouchStart);
      canvas.removeEventListener("touchmove", onTouchMove);
      canvas.removeEventListener("touchend", onTouchEnd);
      canvas.removeEventListener("touchcancel", onTouchCancel);
    };
  }, [loaded, selectMode, isStaging, activateFeature]);

  if (!apiKey) {
    return (
      <div className="flex h-full min-h-[480px] items-center justify-center p-6 text-sm text-black/60 dark:text-white/60">
        Map unavailable — NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN isn&apos;t set.
      </div>
    );
  }

  if (!readyToMount) {
    return <div className="h-full w-full animate-pulse bg-black/5 dark:bg-white/5" />;
  }

  function retryMap() {
    setMapError(null);
    setLoaded(false);
    setStuck(false);
    setRemountKey((k) => k + 1);
  }

  // Matches the iOS app's "center on me" map control. myLocation is kept
  // current by the continuous watchLocation effect above, so this just
  // pans/flies there — no separate fetch needed on every tap.
  // With no location yet, a tap asks again (which can bring back the
  // permission prompt) and explains on screen if it still fails.
  async function handleLocateMe() {
    if (myLocation) {
      setLocationNotice(null);
      mapRef.current?.getMap().flyTo({ center: [myLocation.lng, myLocation.lat], zoom: 15, duration: 800 });
      return;
    }
    if (locating) return;
    setLocating(true);
    setLocationNotice(null);
    try {
      const loc = await getCurrentLocation();
      setMyLocation(loc);
      setLocationError(null);
      mapRef.current?.getMap().flyTo({ center: [loc.lng, loc.lat], zoom: 15, duration: 800 });
    } catch (err) {
      setLocationNotice(err instanceof Error ? err.message : "Couldn't get your location.");
    } finally {
      setLocating(false);
    }
  }

  return (
    // absolute + inset-0 (not h-full/w-full) — the parent (leads-explorer's
    // "relative flex-1" div) has a real flex-computed height, but a plain
    // block child's height:100% doesn't reliably resolve against that (see
    // the note at that call site). Absolute positioning sizes directly off
    // the containing block's actual box, sidestepping the issue — this is
    // what was silently collapsing the whole map to 0 height.
    <div className="absolute inset-0">
      {mapError && (
        <div className="absolute inset-x-0 top-0 z-10 bg-red-600 px-3 py-1.5 text-center text-xs font-medium text-white">
          Map error: {mapError}
        </div>
      )}
      {locationNotice && (
        <div
          role="alert"
          className="absolute left-2 right-12 top-2 z-20 flex items-start gap-2 rounded-lg border border-black/10 bg-white/95 p-2.5 text-xs text-black/80 shadow-lg dark:border-white/10 dark:bg-neutral-950/95 dark:text-white/80"
        >
          <p className="flex-1">{locationNotice}</p>
          <button
            type="button"
            onClick={() => setLocationNotice(null)}
            className="shrink-0 rounded px-1.5 font-medium text-blue-600 dark:text-blue-400"
          >
            OK
          </button>
        </div>
      )}
      {stuck && !loaded && (
        <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 bg-white/95 p-6 text-center dark:bg-neutral-950/95">
          <p className="text-sm text-black/70 dark:text-white/70">
            Map didn&apos;t finish loading{mapError ? "" : " — no error was reported"}.
          </p>
          <Button type="button" size="sm" onClick={retryMap}>
            Retry
          </Button>
        </div>
      )}
      {/* 'load' firing doesn't guarantee the canvas actually painted
          anything visible — confirmed in testing that a WebGL canvas can
          fire 'load' while rendering nothing, so the stuck-timeout above
          can't catch every blank-map case. This is an always-available
          manual escape hatch for exactly that: a fully loaded-but-blank
          map with nothing else prompting a retry. */}
      <div className="absolute right-2 top-2 z-10 flex flex-col gap-2">
        <button
          onClick={retryMap}
          className="flex h-8 w-8 items-center justify-center rounded-full border border-black/10 bg-white/90 text-black/60 shadow active:bg-black/10 dark:border-white/10 dark:bg-neutral-950/90 dark:text-white/60 dark:active:bg-white/20"
          aria-label="Reload map"
          title="Reload map"
        >
          <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} className="h-4 w-4">
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M16.023 9.348h4.992v-.001M2.985 19.644v-4.992m0 0h4.992m-4.993 0 3.181 3.183a8.25 8.25 0 0 0 13.803-3.7M4.031 9.865a8.25 8.25 0 0 1 13.803-3.7l3.181 3.182m0-4.991v4.99"
            />
          </svg>
        </button>
        <button
          onClick={handleToggleSatellite}
          className={cn(
            "flex h-8 w-8 items-center justify-center rounded-full border shadow",
            satellite
              ? "border-blue-600 bg-blue-600 text-white"
              : "border-black/10 bg-white/90 text-black/60 active:bg-black/10 dark:border-white/10 dark:bg-neutral-950/90 dark:text-white/60 dark:active:bg-white/20"
          )}
          aria-label={satellite ? "Switch to streets view" : "Switch to satellite view"}
          title={satellite ? "Streets view" : "Satellite view"}
        >
          <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className="h-4 w-4">
            <path strokeLinecap="round" strokeLinejoin="round" d="m12 2 9 4.5-9 4.5-9-4.5Z" />
            <path strokeLinecap="round" strokeLinejoin="round" d="m3 11.5 9 4.5 9-4.5M3 16.5l9 4.5 9-4.5" />
          </svg>
        </button>
        <button
          onClick={handleLocateMe}
          className={cn(
            "flex h-8 w-8 items-center justify-center rounded-full border border-black/10 bg-white/90 text-black/60 shadow active:bg-black/10 dark:border-white/10 dark:bg-neutral-950/90 dark:text-white/60 dark:active:bg-white/20",
            !myLocation && "opacity-50"
          )}
          aria-label="Center on my location"
          title={locationError ?? (myLocation ? "Center on my location" : "Finding your location…")}
        >
          <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className={cn("h-4 w-4", (!myLocation || locating) && "animate-pulse")}>
            <circle cx="12" cy="12" r="3" />
            <path strokeLinecap="round" d="M12 2v3M12 19v3M2 12h3M19 12h3" />
          </svg>
        </button>
        {!selectMode && !isStaging && (
          <button
            onClick={handleStartPlacingNewPin}
            className="flex h-8 w-8 items-center justify-center rounded-full border border-black/10 bg-white/90 text-black/60 shadow active:bg-black/10 dark:border-white/10 dark:bg-neutral-950/90 dark:text-white/60 dark:active:bg-white/20"
            aria-label="Drop a pin to add a lead"
            title="Drop a pin to add a lead"
          >
            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className="h-4 w-4">
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 21s-7-7.1-7-12a7 7 0 1 1 14 0c0 4.9-7 12-7 12Z" />
              <circle cx="12" cy="9" r="2.5" />
            </svg>
          </button>
        )}
        {/* relative wrapper + right-0 anchored panel (not left-0) so this
            never grows off the left edge of a narrow phone screen — same
            fix as the dashboard Customize menu's earlier mobile bug. */}
        <div className="relative" ref={clusterPanelRef}>
          <button
            onClick={() => setShowClusterPanel((v) => !v)}
            className={cn(
              "flex h-8 w-8 items-center justify-center rounded-full border shadow",
              showClusterPanel
                ? "border-blue-600 bg-blue-600 text-white"
                : "border-black/10 bg-white/90 text-black/60 active:bg-black/10 dark:border-white/10 dark:bg-neutral-950/90 dark:text-white/60 dark:active:bg-white/20"
            )}
            aria-label="Adjust lead clustering"
            title="Adjust lead clustering"
          >
            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className="h-4 w-4">
              <circle cx="8" cy="8" r="3.5" />
              <circle cx="16" cy="16" r="3.5" />
            </svg>
          </button>
          {showClusterPanel && (
            <div className="absolute right-0 top-9 z-10 w-56 rounded-xl border border-black/15 bg-white p-3 shadow-lg dark:border-white/20 dark:bg-neutral-900">
              <div className="flex items-center justify-between gap-2">
                <label className="text-xs font-medium text-black/70 dark:text-white/70">
                  Cluster until zoom {clusterMaxZoomDraft}
                </label>
              </div>
              <input
                type="range"
                min={CLUSTER_MAX_ZOOM_MIN}
                max={CLUSTER_MAX_ZOOM_MAX}
                step={1}
                value={clusterMaxZoomDraft}
                // Updates the displayed number on every tick (cheap,
                // pure UI feedback) but only actually re-clusters the
                // map — see the Source's key comment above for why a
                // remount is what's required — once the drag settles,
                // via onChange/onMouseUp/onTouchEnd below. Avoids
                // triggering a source remount on every pixel of drag.
                onChange={(e) => setClusterMaxZoomDraft(Number(e.target.value))}
                onMouseUp={(e) => commitClusterMaxZoom(Number(e.currentTarget.value))}
                onTouchEnd={(e) => commitClusterMaxZoom(Number(e.currentTarget.value))}
                className="mt-2 w-full"
              />
              <p className="mt-1 text-[11px] text-black/50 dark:text-white/50">
                Lower = pins split apart sooner, without zooming in as far.
              </p>
              {/* Only shown while this panel is open, not a persistent
                  control elsewhere on the map. */}
              {clusterMaxZoom !== DEFAULT_CLUSTER_MAX_ZOOM && (
                <button
                  type="button"
                  onClick={handleResetClusterMaxZoom}
                  className="mt-2 text-xs text-blue-600 hover:underline dark:text-blue-400"
                >
                  Reset to default
                </button>
              )}
            </div>
          )}
        </div>
      </div>
      <Map
      key={remountKey}
      ref={mapRef}
      mapboxAccessToken={apiKey}
      initialViewState={
        savedViewport ?? {
          longitude: center.lng,
          latitude: center.lat,
          zoom: locatedLeads.length > 0 ? 11 : 3.5,
        }
      }
      onMoveEnd={handleMoveEnd}
      mapStyle={satellite ? SATELLITE_STYLE : STREETS_STYLE}
      style={{ width: "100%", height: "100%" }}
      // Bottom padding keeps pins/controls from being hidden under the
      // fixed mobile tab bar (~4rem + safe-area) without shrinking the
      // map's actual rendered area — the map still bleeds full-bleed
      // behind the bar, this just tells Mapbox to treat that strip as
      // obscured for centering/control-placement purposes. Harmless on
      // desktop too, where there's no tab bar to worry about. The Duo's short
      // sideways screen has no tab bar and can't spare the strip.
      padding={{ top: 0, bottom: isDuo ? 0 : 80, left: 0, right: 0 }}
      onLoad={(e) => {
        // Fires again after every style swap (satellite toggle), which
        // drops added images — so stars are (re)drawn whenever missing.
        e.target.on("styleimagemissing", (ev: { id: string }) => {
          if (!ev.id.startsWith(STAR_IMAGE_PREFIX) || e.target.hasImage(ev.id)) return;
          e.target.addImage(ev.id, drawStarImage(ev.id.slice(STAR_IMAGE_PREFIX.length)), {
            pixelRatio: STAR_IMAGE_PIXEL_RATIO,
          });
        });
        setLoaded(true);
      }}
      interactiveLayerIds={isStaging ? [] : selectMode ? ROUTE_TAP_LAYERS : TAP_LAYERS}
      onClick={isStaging ? undefined : handleClick}
      onError={(e) => {
        console.error("Mapbox error:", e.error);
        setMapError(e.error?.message ?? "unknown error — check console");
      }}
    >
      {/* Hidden entirely while fixing one lead's location — "no other
          pins as a distraction," per William. New-pin placement
          deliberately leaves other leads visible instead (useful
          context for spotting duplicates/nearby houses), so this only
          checks fixLocationLead, not the broader isStaging flag. */}
      {!selectMode && !fixLocationLead && (
        <Source
          // Keyed on the committed clusterMaxZoom so changing it forces
          // a real remount — <Source>'s own update logic (react-map-gl)
          // only ever re-applies `data` on a prop change, never cluster
          // config, so a plain prop swap alone would silently do
          // nothing to the already-created Mapbox source underneath.
          key={`leads-${clusterMaxZoom}`}
          id="leads"
          type="geojson"
          data={geojson}
          cluster={true}
          clusterMaxZoom={clusterMaxZoom}
          clusterRadius={50}
        >
          <Layer {...CLUSTER_LAYER} />
          <Layer {...CLUSTER_COUNT_LAYER} />
          <Layer {...UNCLUSTERED_LAYER} />
          <Layer {...SPECIAL_LAYER} />
          <Layer {...UNCLUSTERED_LABEL_LAYER} />
        </Source>
      )}

      {/* Same blue-dot treatment as MapKit's built-in user location —
          Mapbox GL has no built-in equivalent, so this is a plain marker
          instead, continuously repositioned by the watchLocation effect
          above rather than only on "center on me" taps. */}
      {myLocation && (
        <Marker longitude={myLocation.lng} latitude={myLocation.lat}>
          <div className="h-4 w-4 rounded-full border-2 border-white bg-blue-600 shadow-[0_0_0_4px_rgba(37,99,235,0.3)]" />
        </Marker>
      )}

      {/* Route building: every lead unclustered, picked ones numbered —
          see ROUTE_LAYERS. */}
      {selectMode && routeGeojson && (
        <Source id="route-leads" type="geojson" data={routeGeojson}>
          {ROUTE_LAYERS.map((layer) => (
            <Layer key={layer.id} {...layer} />
          ))}
        </Source>
      )}

      {/* The one pin being placed/moved — Mapbox's own Marker dragging
          (not the flaky HTML5 drag-and-drop API) handles mouse AND touch
          natively, so this works the same on a phone as on desktop.
          Panning the map underneath is a separate gesture from grabbing
          this marker, so both stay available at once. */}
      {stagingPosition && (
        <Marker
          longitude={stagingPosition.lng}
          latitude={stagingPosition.lat}
          draggable
          onDragEnd={(e) => setDragOverride({ lat: e.lngLat.lat, lng: e.lngLat.lng })}
        >
          <div className="flex h-8 w-8 -translate-y-1/2 cursor-grab items-center justify-center rounded-full border-[3px] border-white bg-red-600 shadow-lg active:cursor-grabbing">
            <div className="h-2 w-2 rounded-full bg-white" />
          </div>
        </Marker>
      )}
      </Map>

      {/* Below md the bottom tab bar is showing, and the map can run past
          the screen bottom (e.g. the Duo inner screen held upright), so
          pin this bar to the screen just above the tab bar. On desktop it
          sits at the bottom of the map. */}
      {isStaging && (
        <div className="fixed inset-x-0 bottom-[calc(4.75rem+env(safe-area-inset-bottom))] z-30 flex justify-center gap-2 px-4 md:absolute md:bottom-6 md:z-10">
          <div className="flex items-center gap-2 rounded-full border border-black/10 bg-white/95 p-1.5 shadow-lg dark:border-white/10 dark:bg-neutral-950/95">
            <span className="px-2 text-xs text-black/60 dark:text-white/60">
              {fixLocationLead ? "Drag to the correct spot" : "Drag the pin into place"}
            </span>
            <Button type="button" variant="secondary" size="sm" onClick={handleCancelStaging}>
              Cancel
            </Button>
            <Button type="button" size="sm" onClick={handleConfirmStaging}>
              Confirm
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
