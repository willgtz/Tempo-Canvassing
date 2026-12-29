"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { LeadsMap } from "./leads-map";
import { LeadsList } from "./leads-list";
import { SearchableMultiSelect } from "./searchable-multi-select";
import { LeadDetailPanel } from "./lead-detail-panel";
import { AddLeadModal } from "./add-lead-modal";
import { RouteResultPanel } from "./route-result-panel";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";
import { cn } from "@/components/ui/cn";
import { MobileTabBarSpacer } from "@/components/mobile-tab-bar";
import { getCurrentLocation } from "@/lib/geo";
import { usePersistedLeadsFilters } from "./use-persisted-leads-filters";
import { usePersistedActiveRoute } from "./use-persisted-active-route";
import { updateLeadLocation, toggleRouteStopVisited } from "./actions";
import type { AppointmentFormField, Disposition, Lead, Profile, RouteStop } from "./types";
import type { SpecialList } from "@/lib/special-lists";
import { StarIcon } from "./star-icon";

type ViewMode = "map" | "list";

// Key for "regular leads" in the lead-list filter; every other key is a
// special list id.
const REGULAR_LIST_KEY = "regular";

// Overall selection cap — the server (app/api/leads/route/route.ts) splits
// anything beyond Google's own 24-leads-per-request limit into sequential
// chunks, so this is just a sane upper bound on one route, not an API
// constraint in itself.
const MAX_ROUTE_STOPS = 100;

// Lead saves (disposition, note, name, …) update this page's own state
// instead of reloading the page — a reload re-sends every lead the rep
// can see (thousands) to their phone after every tap. Browser back/forward
// re-shows the page from Next's cache, with the leads as first loaded, so
// the edited list is kept here and reused when that same load comes back.
let lastLeadsState: { loadId: string; leads: Lead[] } | null = null;

export function LeadsExplorer({
  leads,
  loadId,
  dispositions,
  profiles,
  appointmentFormFields,
  currentUserId,
  canFilterByRep,
  isAdmin,
  canArchive,
  mapboxAccessToken,
  doorKnockRadiusFeet,
  specialLists,
  soldSpecialLeadIds,
  specialListAccess,
}: {
  leads: Lead[];
  // Different on every server load of the page; the same when back/forward
  // re-shows a cached one.
  loadId: string;
  dispositions: Disposition[];
  profiles: Profile[];
  appointmentFormFields: AppointmentFormField[];
  currentUserId: string;
  canFilterByRep: boolean;
  isAdmin: boolean;
  canArchive: boolean;
  mapboxAccessToken: string;
  doorKnockRadiusFeet: number;
  // Only the lists this user can see — empty for anyone without access,
  // which also hides the lead-list filter entirely.
  specialLists: SpecialList[];
  soldSpecialLeadIds: string[];
  specialListAccess: { list_id: string; user_id: string }[];
}) {
  const [viewMode, setViewMode] = useState<ViewMode>("map");
  // Empty set means "show all" — same convention the Appointments status
  // filter already uses. Multi-select (not a single dropdown value) so a
  // rep can filter to e.g. "Not Home" + "Callback" at once.
  const [dispositionFilter, setDispositionFilter] = useState<Set<string>>(new Set());
  // Empty = every lead this user can see; otherwise REGULAR_LIST_KEY
  // and/or special list ids.
  const [listFilter, setListFilter] = useState<Set<string>>(new Set());
  const [zipFilter, setZipFilter] = useState<string[]>([]);
  const [repFilter, setRepFilter] = useState("all");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [updatedFrom, setUpdatedFrom] = useState("");
  const [updatedTo, setUpdatedTo] = useState("");
  const [addressQuery, setAddressQuery] = useState("");
  const [appliedAddressQuery, setAppliedAddressQuery] = useState("");
  const [leadsState, setLeadsState] = useState(() =>
    lastLeadsState?.loadId === loadId ? lastLeadsState.leads : leads
  );
  useEffect(() => {
    lastLeadsState = { loadId, leads: leadsState };
  }, [loadId, leadsState]);
  // Deep-link support for "Go to Lead" (appointment detail panels) —
  // /leads?lead=<id> opens straight to that lead's detail panel and
  // (in map view) flies the map to it, instead of landing on the
  // unfocused default view.
  const searchParams = useSearchParams();
  const focusLeadId = searchParams.get("lead");
  const [selectedLeadId, setSelectedLeadId] = useState<string | null>(focusLeadId);
  const [showAddLead, setShowAddLead] = useState(false);
  // Set when Add Lead was opened by confirming a dropped pin on the map
  // (leads-map.tsx's "drop a pin" mode) rather than the plain "+ Add
  // Lead" button — AddLeadModal uses this to lock the lead's location to
  // exactly this point and reverse-geocode it for a pre-filled (but
  // still freely editable) address.
  const [newPinLocation, setNewPinLocation] = useState<{ lat: number; lng: number } | null>(null);
  // "Fix Location" from the Lead Detail Panel — non-null while the map
  // is in its one-pin-draggable mode for this specific lead.
  const [fixLocationLead, setFixLocationLead] = useState<Lead | null>(null);
  const [fixLocationError, setFixLocationError] = useState<string | null>(null);
  // "Reuse this route" deep-link from Route History (/leads/routes) —
  // /leads?reroute=<comma-separated lead ids> drops straight into select
  // mode with that route's stops pre-selected, so hitting Route rebuilds
  // it with a fresh current-location origin and fresh Google ordering
  // rather than replaying stale directions. Some of those leads may no
  // longer be visible to this viewer (reassigned, archived, deleted) —
  // silently dropped from the selection, surfaced via rerouteDroppedCount
  // below rather than erroring.
  const rerouteParam = searchParams.get("reroute");
  const rerouteRequestedIds = rerouteParam ? rerouteParam.split(",").filter(Boolean) : [];
  const rerouteLeadIds = (() => {
    if (rerouteRequestedIds.length === 0) return [];
    const visibleIds = new Set(leads.map((l) => l.id));
    return rerouteRequestedIds.filter((id) => visibleIds.has(id)).slice(0, MAX_ROUTE_STOPS);
  })();
  const rerouteDroppedCount = rerouteRequestedIds.length - rerouteLeadIds.length;
  // Reusing a route skips select mode entirely and auto-builds on mount
  // (see the effect below) — select mode only turns on here as a
  // fallback if that auto-build fails, so the user has a manual retry.
  const [selectMode, setSelectMode] = useState(false);
  const [selectedLeadIds, setSelectedLeadIds] = useState<string[]>(rerouteLeadIds);
  const [showRerouteBanner, setShowRerouteBanner] = useState(false);
  // Set while the pending build is a "Reuse this route" replay — tells
  // the server to keep the given lead order instead of letting Google
  // reoptimize it. Reset back to false once consumed by a build (success
  // or a fresh manual selection), so it never leaks into an unrelated
  // route.
  const [reuseExactOrder, setReuseExactOrder] = useState(rerouteLeadIds.length > 0);
  const [routeStops, setRouteStops] = useState<RouteStop[] | null>(null);
  const [routeSkipped, setRouteSkipped] = useState(0);
  const [routeId, setRouteId] = useState<string | null>(null);
  // Whether the CURRENTLY DISPLAYED route (routeStops above) was built
  // with order preserved — captured at build time since reuseExactOrder
  // itself gets reset right after, and this still needs to drive the
  // result panel's copy for as long as this route stays open.
  const [routePreservesOrder, setRoutePreservesOrder] = useState(false);
  // Scoped to the live route only, not persisted to Route History —
  // still saved to the routes row itself (toggleRouteStopVisited) and
  // mirrored into localStorage below, so neither a refresh nor a
  // minimize/reopen cycle loses checked-off progress.
  const [visitedLeadIds, setVisitedLeadIds] = useState<Set<string>>(new Set());
  // Hides the route panel but keeps the route itself alive, surfaced via
  // a slim top bar instead — distinct from actually ending the route.
  const [isRouteMinimized, setIsRouteMinimized] = useState(false);
  const [routeError, setRouteError] = useState<string | null>(null);
  const [isRouting, startRouting] = useTransition();
  const [, startTogglingVisited] = useTransition();
  const [showMobileFilters, setShowMobileFilters] = useState(false);
  const [showMobileSearch, setShowMobileSearch] = useState(false);
  // Desktop/iPad filter drop-down; closes on a click anywhere outside it.
  const [showDesktopFilters, setShowDesktopFilters] = useState(false);
  const desktopFiltersRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!showDesktopFilters) return;
    function handleClickOutside(e: MouseEvent) {
      if (desktopFiltersRef.current && !desktopFiltersRef.current.contains(e.target as Node)) setShowDesktopFilters(false);
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [showDesktopFilters]);

  // Filters (and view mode) survive a refresh/reopen — restored once on
  // mount below, written back on every subsequent change. Scoped to
  // this browser/device, not shared data, so localStorage (via the
  // usePersistedLeadsFilters hook) is the right store, same reasoning
  // as useWidgetVisibility.
  const { restored: restoredFilters, save: savePersistedFilters } = usePersistedLeadsFilters();
  const hasHydratedFilters = useRef(false);

  useEffect(() => {
    if (!restoredFilters || hasHydratedFilters.current) return;
    hasHydratedFilters.current = true;
    // Deep-link (?lead=) selection already seeded viewMode/etc from props
    // at mount — restoring here can still safely override viewMode itself
    // (which tab was open), just not selectedLeadId (left untouched).
    setDispositionFilter(new Set(restoredFilters.dispositionFilter));
    // Drops any list this user has since lost access to.
    setListFilter(
      new Set(
        restoredFilters.listFilter.filter(
          (key) => key === REGULAR_LIST_KEY || specialLists.some((l) => l.id === key)
        )
      )
    );
    setZipFilter(restoredFilters.zipFilter);
    setRepFilter(restoredFilters.repFilter);
    setDateFrom(restoredFilters.dateFrom);
    setDateTo(restoredFilters.dateTo);
    setUpdatedFrom(restoredFilters.updatedFrom);
    setUpdatedTo(restoredFilters.updatedTo);
    setAppliedAddressQuery(restoredFilters.appliedAddressQuery);
    setAddressQuery(restoredFilters.appliedAddressQuery);
    setViewMode(restoredFilters.viewMode);
  }, [restoredFilters, specialLists]);

  useEffect(() => {
    savePersistedFilters({
      dispositionFilter: Array.from(dispositionFilter),
      listFilter: Array.from(listFilter),
      zipFilter,
      repFilter,
      dateFrom,
      dateTo,
      updatedFrom,
      updatedTo,
      appliedAddressQuery,
      viewMode,
    });
  }, [
    dispositionFilter,
    listFilter,
    zipFilter,
    repFilter,
    dateFrom,
    dateTo,
    updatedFrom,
    updatedTo,
    appliedAddressQuery,
    viewMode,
    savePersistedFilters,
  ]);

  // In-progress route survives a refresh/navigate-away-and-back, until
  // explicitly ended (End Route button in RouteResultPanel) — same
  // restore-once/save-on-change pattern as the filters above.
  const { restored: restoredRoute, save: saveActiveRoute } = usePersistedActiveRoute();
  const hasHydratedRoute = useRef(false);

  // A "Reuse this route" link means the user explicitly wants a different
  // route than whatever was previously left active — skip restoring the
  // stale one out from under the fresh auto-build it's about to kick off.
  const skipRouteRestore = rerouteLeadIds.length > 0;

  useEffect(() => {
    if (!restoredRoute || hasHydratedRoute.current || skipRouteRestore) return;
    hasHydratedRoute.current = true;
    setRouteStops(restoredRoute.stops);
    setRouteSkipped(restoredRoute.skippedCount);
    setRouteId(restoredRoute.routeId);
    setVisitedLeadIds(new Set(restoredRoute.visitedLeadIds));
    setRoutePreservesOrder(restoredRoute.preserveOrder);
  }, [restoredRoute, skipRouteRestore]);

  useEffect(() => {
    if (routeStops) {
      saveActiveRoute({
        routeId,
        stops: routeStops,
        skippedCount: routeSkipped,
        visitedLeadIds: Array.from(visitedLeadIds),
        preserveOrder: routePreservesOrder,
      });
    } else {
      saveActiveRoute(null);
    }
  }, [routeStops, routeId, routeSkipped, visitedLeadIds, routePreservesOrder, saveActiveRoute]);

  const dispositionById = useMemo(
    () => new Map(dispositions.map((d) => [d.id, d])),
    [dispositions]
  );

  const specialListById = useMemo(() => new Map(specialLists.map((l) => [l.id, l])), [specialLists]);
  const hasSpecialAccess = specialLists.length > 0;
  // Special-only sub-dispos (Dead Lead) never apply to regular leads, and
  // only people with a list need to filter by them.
  const regularDispositions = useMemo(() => dispositions.filter((d) => !d.special_only), [dispositions]);
  const filterDispositions = hasSpecialAccess ? dispositions : regularDispositions;
  const soldSpecialLeadIdSet = useMemo(() => new Set(soldSpecialLeadIds), [soldSpecialLeadIds]);
  const specialAccessByList = useMemo(() => {
    const byList = new Map<string, Set<string>>();
    for (const row of specialListAccess) {
      if (!byList.has(row.list_id)) byList.set(row.list_id, new Set());
      byList.get(row.list_id)!.add(row.user_id);
    }
    return byList;
  }, [specialListAccess]);

  // Every active profile, not just reps who hold a direct zip
  // assignment — a rep can now also see leads purely through team-based
  // sharing, so they need to be selectable here too, in order to preview
  // what they can see at all.
  const repOptions = useMemo(() => {
    return profiles
      .filter((p) => p.active)
      .map((p) => ({ id: p.id, name: p.full_name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [profiles]);

  // Every zipcode actually present among the currently-loaded leads —
  // for this viewer (a team_lead/admin, per canFilterByRep), leads is
  // already everything leads_select lets them see, so this naturally
  // includes zips with no direct assignment. Narrowed to the selected
  // rep's effective zips below once that fetch resolves.
  const zipOptions = useMemo(() => {
    return Array.from(new Set(leads.map((l) => l.zipcode)))
      .sort()
      .map((z) => ({ value: z, label: z }));
  }, [leads]);

  // The selected rep's TRUE effective visibility — their own zip
  // assignments plus their manager-hierarchy subtree plus (since Teams)
  // their teammates' zips, computed live via visible_zipcodes/
  // teammate_ids.
  // Tagged with the repId it was fetched for, so a stale response from
  // whichever rep was PREVIOUSLY selected is never mistaken for the
  // current one while a new fetch is in flight — "loading" and "stale"
  // are both just derived from this not matching repFilter, no separate
  // boolean needed.
  const [effectiveRepData, setEffectiveRepData] = useState<{
    repId: string;
    zips: Set<string>;
    teammates: Set<string>;
    manualPinZips: Set<string>;
  } | null>(null);
  const [repPreviewError, setRepPreviewError] = useState<string | null>(null);

  useEffect(() => {
    if (repFilter === "all") return;
    let cancelled = false;
    fetch(`/api/reps/${repFilter}/effective-zips`)
      .then(async (res) => {
        if (!res.ok) throw new Error((await res.json()).error ?? "Failed to load rep's visibility.");
        return res.json() as Promise<{ zipcodes: string[]; teammateIds: string[]; manualPinZipcodes: string[] }>;
      })
      .then((data) => {
        if (cancelled) return;
        setEffectiveRepData({
          repId: repFilter,
          zips: new Set(data.zipcodes),
          teammates: new Set(data.teammateIds),
          manualPinZips: new Set(data.manualPinZipcodes),
        });
        setRepPreviewError(null);
      })
      .catch((err: Error) => {
        if (!cancelled) setRepPreviewError(err.message);
      });
    return () => {
      cancelled = true;
    };
  }, [repFilter]);

  const effectiveRepZips =
    repFilter !== "all" && effectiveRepData?.repId === repFilter ? effectiveRepData.zips : null;
  const effectiveRepTeammates =
    repFilter !== "all" && effectiveRepData?.repId === repFilter ? effectiveRepData.teammates : null;
  const effectiveRepManualPinZips =
    repFilter !== "all" && effectiveRepData?.repId === repFilter ? effectiveRepData.manualPinZips : null;
  const loadingRepPreview = repFilter !== "all" && effectiveRepZips === null && !repPreviewError;

  // Zip dropdown options narrow to the selected rep's effective zips.
  const zipOptionsForRep = useMemo(() => {
    if (repFilter === "all" || !effectiveRepZips) return zipOptions;
    return zipOptions.filter((o) => effectiveRepZips.has(o.value));
  }, [zipOptions, repFilter, effectiveRepZips]);

  const filteredLeads = useMemo(() => {
    const zipSet = zipFilter.length > 0 ? new Set(zipFilter) : null;
    const addressQueryLower = appliedAddressQuery.trim().toLowerCase();

    return leadsState.filter((lead) => {
      if (dispositionFilter.size > 0 && !dispositionFilter.has(lead.disposition_id ?? "")) return false;
      if (listFilter.size > 0 && !listFilter.has(lead.special_list_id ?? REGULAR_LIST_KEY)) return false;
      if (zipSet && !zipSet.has(lead.zipcode)) return false;

      // Mirrors leads_select's real logic (zip visibility for regular
      // leads; own/teammate entry or a team lead's own zip for manual
      // ones; list access for special leads, which ignore zips) minus
      // its appointment-assignment clause — a lead visible to this rep
      // ONLY because they're assigned to an appointment on it won't
      // show up here. Accepted simplification for a "what can they
      // broadly see" preview.
      if (repFilter !== "all" && lead.special_list_id) {
        if (!specialAccessByList.get(lead.special_list_id)?.has(repFilter)) return false;
      } else if (repFilter !== "all" && effectiveRepZips) {
        const isManualCarveOut =
          lead.is_manual &&
          (lead.entered_by === repFilter ||
            (lead.entered_by != null && effectiveRepTeammates?.has(lead.entered_by)) === true ||
            effectiveRepManualPinZips?.has(lead.zipcode) === true);
        if (lead.is_manual ? !isManualCarveOut : !effectiveRepZips.has(lead.zipcode)) return false;
      }

      const leadDate = lead.created_at.slice(0, 10);
      if (dateFrom && leadDate < dateFrom) return false;
      if (dateTo && leadDate > dateTo) return false;

      const leadUpdatedDate = lead.updated_at.slice(0, 10);
      if (updatedFrom && leadUpdatedDate < updatedFrom) return false;
      if (updatedTo && leadUpdatedDate > updatedTo) return false;

      if (addressQueryLower) {
        const haystack = `${lead.address_line} ${lead.city ?? ""}`.toLowerCase();
        if (!haystack.includes(addressQueryLower)) return false;
      }

      return true;
    });
  }, [
    leadsState,
    dispositionFilter,
    listFilter,
    specialAccessByList,
    zipFilter,
    repFilter,
    effectiveRepZips,
    effectiveRepTeammates,
    effectiveRepManualPinZips,
    dateFrom,
    dateTo,
    updatedFrom,
    updatedTo,
    appliedAddressQuery,
  ]);

  // A special lead leaves the map (but stays in List view, for tracking)
  // once it's marked with one of its list's map-hiding sub-dispos (Dead
  // Lead) or an appointment set from it was marked sold.
  const mapLeads = useMemo(
    () =>
      filteredLeads.filter((lead) => {
        if (!lead.special_list_id) return true;
        if (soldSpecialLeadIdSet.has(lead.id)) return false;
        const list = specialListById.get(lead.special_list_id);
        return !(lead.disposition_id && list?.map_hidden_disposition_ids.includes(lead.disposition_id));
      }),
    [filteredLeads, soldSpecialLeadIdSet, specialListById]
  );
  const hiddenFromMapCount = filteredLeads.length - mapLeads.length;

  const withoutLocation = mapLeads.filter((l) => l.lat == null || l.lng == null).length;

  const activeFilterCount =
    (dispositionFilter.size > 0 ? 1 : 0) +
    (listFilter.size > 0 ? 1 : 0) +
    (repFilter !== "all" ? 1 : 0) +
    (zipFilter.length > 0 ? 1 : 0) +
    (dateFrom ? 1 : 0) +
    (dateTo ? 1 : 0) +
    (updatedFrom ? 1 : 0) +
    (updatedTo ? 1 : 0);

  const selectedLead = selectedLeadId
    ? (leadsState.find((l) => l.id === selectedLeadId) ?? null)
    : null;

  function handleClearFilters() {
    setDispositionFilter(new Set());
    setListFilter(new Set());
    setZipFilter([]);
    setRepFilter("all");
    setDateFrom("");
    setDateTo("");
    setUpdatedFrom("");
    setUpdatedTo("");
    setAddressQuery("");
    setAppliedAddressQuery("");
  }

  function toggleDisposition(dispositionId: string) {
    setDispositionFilter((prev) => {
      const next = new Set(prev);
      if (next.has(dispositionId)) next.delete(dispositionId);
      else next.add(dispositionId);
      return next;
    });
  }

  function toggleList(key: string) {
    setListFilter((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  const listFilterSection = hasSpecialAccess && (
    <div className="space-y-1">
      <label className="text-xs font-medium">Lead lists</label>
      <div className="flex flex-wrap items-center gap-2">
        {[
          { key: "", label: "All" },
          { key: REGULAR_LIST_KEY, label: "Regular leads" },
          ...specialLists.map((l) => ({ key: l.id, label: l.name, color: l.color })),
        ].map((option) => {
          const active = option.key === "" ? listFilter.size === 0 : listFilter.has(option.key);
          return (
            <button
              key={option.key || "all"}
              onClick={() => (option.key === "" ? setListFilter(new Set()) : toggleList(option.key))}
              className={cn(
                "flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors",
                active
                  ? "border-blue-600 bg-blue-600 text-white dark:border-blue-500 dark:bg-blue-500"
                  : "border-black/15 hover:bg-black/5 dark:border-white/20 dark:hover:bg-white/10"
              )}
            >
              {"color" in option && <StarIcon color={option.color} className="h-3.5 w-3.5" />}
              {option.label}
            </button>
          );
        })}
      </div>
    </div>
  );

  function handleTogglePin(leadId: string) {
    setSelectedLeadIds((prev) => {
      if (prev.includes(leadId)) return prev.filter((id) => id !== leadId);
      if (prev.length >= MAX_ROUTE_STOPS) return prev;
      return [...prev, leadId];
    });
  }

  function handleCancelSelect() {
    setSelectMode(false);
    setSelectedLeadIds([]);
    setRouteError(null);
    setShowRerouteBanner(false);
    setReuseExactOrder(false);
  }

  // Starts a brand-new, from-scratch selection — distinct from the
  // "Reuse this route" deep link, which seeds selectMode/selectedLeadIds
  // itself and must NOT be clobbered back to false here.
  function handleStartSelect() {
    setSelectMode(true);
    setReuseExactOrder(false);
  }

  function handleConfirmNewPin(lat: number, lng: number) {
    setNewPinLocation({ lat, lng });
    setShowAddLead(true);
  }

  function handleFixLocation(lead: Lead) {
    setFixLocationError(null);
    setFixLocationLead(lead);
    setSelectedLeadId(null); // close the detail panel — full map visibility while dragging
    setViewMode("map");
  }

  function handleConfirmFixLocation(leadId: string, lat: number, lng: number) {
    setFixLocationError(null);
    updateLeadLocation(leadId, lat, lng).then((result) => {
      if (!result.ok) {
        setFixLocationError(result.error);
        return;
      }
      setLeadsState((prev) =>
        prev.map((l) => (l.id === leadId ? { ...l, lat, lng, geocode_precision: "MANUAL" } : l))
      );
      setFixLocationLead(null);
    });
  }

  function handleBuildRoute() {
    setRouteError(null);
    startRouting(async () => {
      let origin;
      try {
        origin = await getCurrentLocation();
      } catch (err) {
        setRouteError(err instanceof Error ? err.message : "Couldn't get your location.");
        // Reusing a route skips select mode and builds straight away — if
        // that fails, fall back into select mode (pins already selected)
        // so the user has a manual Route button to retry with.
        setSelectMode(true);
        if (reuseExactOrder) setShowRerouteBanner(true);
        return;
      }

      const res = await fetch("/api/leads/route", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ leadIds: selectedLeadIds, origin, preserveOrder: reuseExactOrder }),
      });
      const data = await res.json();
      if (!res.ok) {
        setRouteError(data.error ?? "Failed to build route.");
        setSelectMode(true);
        if (reuseExactOrder) setShowRerouteBanner(true);
        return;
      }
      setRouteStops(data.stops);
      setRouteSkipped(data.skippedCount ?? 0);
      setRouteId(data.routeId ?? null);
      setRoutePreservesOrder(reuseExactOrder);
      setVisitedLeadIds(new Set());
      setIsRouteMinimized(false);
      setSelectMode(false);
      setSelectedLeadIds([]);
      setShowRerouteBanner(false);
      setReuseExactOrder(false);
    });
  }

  // "Reuse this route" (/leads?reroute=...) auto-builds immediately on
  // arrival instead of requiring the user to re-click Route — selectMode/
  // selectedLeadIds/reuseExactOrder above are already seeded for exactly
  // this request. Guarded by a ref (not an empty-dep effect re-run check)
  // so this fires exactly once per page load, even under Strict Mode's
  // double-invoke in dev, and never again on a later re-render.
  const hasAutoRouted = useRef(false);
  useEffect(() => {
    if (rerouteLeadIds.length === 0 || hasAutoRouted.current) return;
    hasAutoRouted.current = true;
    handleBuildRoute();
    // Intentionally run once on mount only — rerouteLeadIds/handleBuildRoute
    // are derived fresh every render, not meant to retrigger this.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function handleToggleVisited(leadId: string) {
    if (!routeId) return;
    const nowVisited = !visitedLeadIds.has(leadId);
    setVisitedLeadIds((prev) => {
      const next = new Set(prev);
      if (nowVisited) next.add(leadId);
      else next.delete(leadId);
      return next;
    });
    startTogglingVisited(async () => {
      const result = await toggleRouteStopVisited(routeId, leadId, nowVisited);
      if (!result.ok) {
        // Revert the optimistic update on failure.
        setVisitedLeadIds((prev) => {
          const next = new Set(prev);
          if (nowVisited) next.delete(leadId);
          else next.add(leadId);
          return next;
        });
      }
    });
  }

  function handleEndRoute() {
    setRouteStops(null);
    setRouteSkipped(0);
    setRouteId(null);
    setRoutePreservesOrder(false);
    setVisitedLeadIds(new Set());
    setIsRouteMinimized(false);
  }

  return (
    <div className="duo-float-host flex flex-1 flex-col">
      {/* Mobile: one slim row (search + filter + add + view toggle, or the
          select-mode controls), a fraction of the desktop filter bar's
          height — the map is the main feature on a phone and needed most
          of the vertical space back, matching how the native app puts
          search/filter in a small floating capsule rather than a full
          inline form. Full filter set (Disposition/Rep/Zip/dates) moved
          into a bottom sheet opened via the filter icon, not removed. */}
      <div
        className={cn(
          "duo-show-flex flex items-center justify-end gap-2 border-b border-black/10 px-3 py-2 md:hidden dark:border-white/10",
          viewMode === "map" && "duo-map-toolbar"
        )}
      >
        {selectMode ? (
          <>
            <span className="flex-1 text-sm">
              {selectedLeadIds.length} selected
              {viewMode === "list" && (
                <span className="block text-xs text-black/50 dark:text-white/50">Switch to Map to pick pins</span>
              )}
            </span>
            <Button type="button" size="sm" onClick={handleBuildRoute} disabled={selectedLeadIds.length < 1 || isRouting}>
              {isRouting ? "Routing…" : "Route"}
            </Button>
            <Button type="button" variant="secondary" size="sm" onClick={handleCancelSelect}>
              Cancel
            </Button>
            {routeError && (
              <span className="duo-show-inline hidden text-sm text-red-600 dark:text-red-400">{routeError}</span>
            )}
          </>
        ) : showMobileSearch ? (
          <>
            <Input
              autoFocus
              value={addressQuery}
              onChange={(e) => setAddressQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  setAppliedAddressQuery(addressQuery);
                }
                if (e.key === "Escape") {
                  e.preventDefault();
                  setShowMobileSearch(false);
                }
              }}
              placeholder="Search address"
              className="min-w-0 flex-1 rounded-full"
            />
            <button
              onClick={() => {
                setShowMobileSearch(false);
                setAddressQuery("");
                setAppliedAddressQuery("");
              }}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-black/15 active:bg-black/10 dark:border-white/20 dark:active:bg-white/20"
              aria-label="Close search"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className="h-4.5 w-4.5">
                <path strokeLinecap="round" strokeLinejoin="round" d="M6 6l12 12M18 6L6 18" />
              </svg>
            </button>
          </>
        ) : (
          <>
            {/* Collapsed to an icon by default — a full-width search
                input was eating almost as much of the compact bar as
                the old desktop filter block did, working against the
                whole point of this row (max space for the map). Expands
                in place when tapped instead of always being open. */}
            <button
              onClick={() => setShowMobileSearch(true)}
              className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-black/15 active:bg-black/10 dark:border-white/20 dark:active:bg-white/20"
              aria-label="Search address"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className="h-4.5 w-4.5">
                <circle cx="11" cy="11" r="7" />
                <path strokeLinecap="round" d="M21 21l-4.3-4.3" />
              </svg>
              {appliedAddressQuery && (
                <span className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full bg-blue-600" />
              )}
            </button>
            <button
              onClick={() => setShowMobileFilters(true)}
              className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-black/15 active:bg-black/10 dark:border-white/20 dark:active:bg-white/20"
              aria-label="Filters"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className="h-4.5 w-4.5">
                <path strokeLinecap="round" strokeLinejoin="round" d="M4 6h16M7 12h10M10 18h4" />
              </svg>
              {activeFilterCount > 0 && (
                <span className="absolute -right-1 -top-1 flex h-4 w-4 items-center justify-center rounded-full bg-blue-600 text-[10px] font-bold text-white">
                  {activeFilterCount}
                </span>
              )}
            </button>
            <button
              onClick={() => setShowAddLead(true)}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-black/15 active:bg-black/10 dark:border-white/20 dark:active:bg-white/20"
              aria-label="Add lead"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className="h-4.5 w-4.5">
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 5v14M5 12h14" />
              </svg>
            </button>
            {/* Route-building was only reachable buried inside the
                filter sheet — pulled it out to its own icon here since
                it's a primary map action, not a filter. Map-only: select
                mode picks pins on the map, nothing to select in List. */}
            {viewMode === "map" && (
              <button
                onClick={handleStartSelect}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-black/15 active:bg-black/10 dark:border-white/20 dark:active:bg-white/20"
                aria-label="Select leads for route"
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className="h-4.5 w-4.5">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M4 19c3-6 5-3 7-8s3-6 9-6" strokeDasharray="2.5 2.5" />
                  <circle cx="4" cy="19" r="1.6" fill="currentColor" stroke="none" />
                  <circle cx="20" cy="5" r="1.6" fill="currentColor" stroke="none" />
                </svg>
              </button>
            )}
            <span className="duo-show-inline hidden shrink-0 px-1 text-sm text-black/60 dark:text-white/60">
              {filteredLeads.length} lead{filteredLeads.length === 1 ? "" : "s"}
            </span>
            <div className="flex shrink-0 overflow-hidden rounded-full border border-black/15 dark:border-white/20">
              <button
                onClick={() => setViewMode("map")}
                className={cn("flex h-9 w-9 items-center justify-center", viewMode === "map" ? "bg-blue-600 text-white dark:bg-blue-500" : "")}
                aria-label="Map view"
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className="h-4.5 w-4.5">
                  <path d="M9 20 3 17.5V6L9 8.5m0 11.5 6-2.5m-6 2.5V8.5m6 9 6 2.5V8.5L15 6m0 11.5V6m0 0L9 8.5" />
                </svg>
              </button>
              <button
                onClick={() => setViewMode("list")}
                className={cn("flex h-9 w-9 items-center justify-center", viewMode === "list" ? "bg-blue-600 text-white dark:bg-blue-500" : "")}
                aria-label="List view"
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className="h-4.5 w-4.5">
                  <path strokeLinecap="round" d="M4 6h16M4 12h16M4 18h16" />
                </svg>
              </button>
            </div>
          </>
        )}
      </div>

      {showMobileFilters && (
        <>
          <div className="duo-side-backdrop fixed inset-0 z-30 bg-black/30 backdrop-blur-sm md:hidden" onClick={() => setShowMobileFilters(false)} />
          <div className="fixed inset-x-0 bottom-0 z-40 duo-side-panel duo-show-block max-h-[80vh] space-y-4 overflow-y-auto rounded-t-2xl border-t border-black/10 bg-white/90 p-5 backdrop-blur-xl md:hidden dark:border-white/10 dark:bg-neutral-950/90">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold">Filters</h2>
              <Button variant="ghost" size="sm" onClick={() => setShowMobileFilters(false)}>
                Done
              </Button>
            </div>

            <div className="space-y-1">
              <label className="text-xs font-medium">Disposition</label>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  onClick={() => setDispositionFilter(new Set())}
                  className={cn(
                    "rounded-full border px-3 py-1 text-xs font-medium transition-colors",
                    dispositionFilter.size === 0
                      ? "border-blue-600 bg-blue-600 text-white dark:border-blue-500 dark:bg-blue-500"
                      : "border-black/15 hover:bg-black/5 dark:border-white/20 dark:hover:bg-white/10"
                  )}
                >
                  All
                </button>
                {/* Toggles the "" key — filteredLeads already keys off
                    lead.disposition_id ?? "", so this needs no separate
                    filter logic, just a way to select it. */}
                <button
                  onClick={() => toggleDisposition("")}
                  className={cn(
                    "flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors",
                    dispositionFilter.has("")
                      ? "border-blue-600 bg-blue-600 text-white dark:border-blue-500 dark:bg-blue-500"
                      : "border-black/15 hover:bg-black/5 dark:border-white/20 dark:hover:bg-white/10"
                  )}
                >
                  <span className="inline-block h-2 w-2 rounded-full border border-black/20 dark:border-white/30" />
                  No disposition
                </button>
                {filterDispositions.map((d) => (
                  <button
                    key={d.id}
                    onClick={() => toggleDisposition(d.id)}
                    className={cn(
                      "flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors",
                      dispositionFilter.has(d.id)
                        ? "border-blue-600 bg-blue-600 text-white dark:border-blue-500 dark:bg-blue-500"
                        : "border-black/15 hover:bg-black/5 dark:border-white/20 dark:hover:bg-white/10"
                    )}
                  >
                    <span className="inline-block h-2 w-2 rounded-full" style={{ backgroundColor: d.color }} />
                    {d.name}
                  </button>
                ))}
              </div>
            </div>

            {listFilterSection}

            {canFilterByRep && (
              <div className="space-y-1">
                <label className="text-xs font-medium">Rep</label>
                <Select
                  value={repFilter}
                  onChange={(e) => {
                    setRepFilter(e.target.value);
                    setZipFilter([]);
                  }}
                  className="block w-full"
                >
                  <option value="all">All reps</option>
                  {repOptions.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.id === currentUserId ? `${r.name} (me)` : r.name}
                    </option>
                  ))}
                </Select>
                {repFilter !== "all" && loadingRepPreview && (
                  <p className="text-xs text-black/50 dark:text-white/50">Loading…</p>
                )}
                {repFilter !== "all" && repPreviewError && (
                  <p className="text-xs text-red-600 dark:text-red-400">{repPreviewError}</p>
                )}
              </div>
            )}

            <SearchableMultiSelect
              label="Zip"
              options={zipOptionsForRep}
              selected={zipFilter}
              onChange={setZipFilter}
              emptyMessage="No zips assigned yet"
            />

            {/* Stacked below sm (real phones), side-by-side from sm up —
                native date inputs render very differently across mobile
                browsers (some render a full localized date string, not
                just mm/dd/yyyy) and can't be reliably sized down to fit
                half a narrow phone screen, so this doesn't rely on
                squeezing two into one row on the narrowest viewports at
                all. min-w-0 kept for the sm:grid-cols-2 case, where CSS
                Grid's default min-width:auto could otherwise still let
                a wide date input overflow its track. */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="min-w-0 space-y-1">
                <label className="text-xs font-medium">Created from</label>
                <Input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} className="block w-full" />
              </div>
              <div className="min-w-0 space-y-1">
                <label className="text-xs font-medium">Created to</label>
                <Input type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} className="block w-full" />
              </div>
              <div className="min-w-0 space-y-1">
                <label className="text-xs font-medium">Updated from</label>
                <Input type="date" value={updatedFrom} onChange={(e) => setUpdatedFrom(e.target.value)} className="block w-full" />
              </div>
              <div className="min-w-0 space-y-1">
                <label className="text-xs font-medium">Updated to</label>
                <Input type="date" value={updatedTo} onChange={(e) => setUpdatedTo(e.target.value)} className="block w-full" />
              </div>
            </div>

            <div className="flex gap-2 border-t border-black/10 pt-4 dark:border-white/10">
              <Link
                href="/leads/routes"
                className="flex flex-1 items-center justify-center rounded-full border border-black/15 px-3 py-1.5 text-sm font-medium hover:bg-black/5 dark:border-white/20 dark:hover:bg-white/10"
              >
                Route History
              </Link>
              <Button type="button" variant="secondary" onClick={handleClearFilters} className="flex-1">
                Clear Filters
              </Button>
            </div>
          </div>
        </>
      )}

      {/* Desktop / iPad: one slim bar (search, Filters, actions, view
          toggle) so the map gets the rest of the screen. Every filter
          (disposition, special lists, rep, zip, dates) lives in a
          drop-down under the bar that closes on a click outside. */}
      <div ref={desktopFiltersRef} className="duo-hide relative hidden border-b border-black/10 px-4 py-2 md:block lg:px-6 dark:border-white/10">
        <div className="flex items-center gap-2">
          <div className="flex min-w-0 gap-1">
            <Input
              value={addressQuery}
              onChange={(e) => setAddressQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  setAppliedAddressQuery(addressQuery);
                }
              }}
              placeholder="Search address"
              className="w-36 lg:w-64"
            />
            <Button type="button" variant="secondary" size="sm" onClick={() => setAppliedAddressQuery(addressQuery)}>
              Search
            </Button>
          </div>
          <button
            type="button"
            onClick={() => setShowDesktopFilters((o) => !o)}
            aria-expanded={showDesktopFilters}
            className={cn(
              "flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1 text-sm font-medium transition-colors",
              showDesktopFilters || activeFilterCount > 0
                ? "border-blue-600 text-blue-700 dark:border-blue-500 dark:text-blue-300"
                : "border-black/15 hover:bg-black/5 dark:border-white/20 dark:hover:bg-white/10"
            )}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className="h-4 w-4">
              <path strokeLinecap="round" strokeLinejoin="round" d="M4 6h16M7 12h10M10 18h4" />
            </svg>
            Filters{activeFilterCount > 0 && ` (${activeFilterCount})`}
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} className={cn("h-3.5 w-3.5 transition-transform", showDesktopFilters && "rotate-180")}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 8.25 12 15.75 4.5 8.25" />
            </svg>
          </button>
          {activeFilterCount > 0 && (
            <button
              type="button"
              onClick={handleClearFilters}
              className="shrink-0 text-sm text-black/50 underline-offset-2 hover:underline dark:text-white/50"
            >
              Clear
            </button>
          )}

        <div className="ml-auto flex shrink-0 items-center gap-2">
          {selectMode ? (
            <>
              <span className="text-sm">
                {selectedLeadIds.length} selected
                {viewMode === "list" && (
                  <span className="ml-1 text-black/50 dark:text-white/50">
                    (switch to Map to pick pins)
                  </span>
                )}
              </span>
              <Button
                type="button"
                size="sm"
                onClick={handleBuildRoute}
                disabled={selectedLeadIds.length < 1 || isRouting}
              >
                {isRouting ? "Routing…" : "Route"}
              </Button>
              <Button type="button" variant="secondary" size="sm" onClick={handleCancelSelect}>
                Cancel
              </Button>
              {routeError && (
                <span className="text-sm text-red-600 dark:text-red-400">{routeError}</span>
              )}
            </>
          ) : (
            <>
              <Button type="button" size="sm" onClick={() => setShowAddLead(true)}>
                + Add Lead
              </Button>
              <Button type="button" variant="secondary" size="sm" onClick={handleStartSelect}>
                Select<span className="hidden lg:inline">&nbsp;Leads</span>
              </Button>
            </>
          )}
          <span className="text-sm text-black/60 dark:text-white/60">
            {filteredLeads.length} lead{filteredLeads.length === 1 ? "" : "s"}
            <span className="hidden xl:inline">
              {viewMode === "map" && withoutLocation > 0 && ` (${withoutLocation} without a location)`}
              {viewMode === "map" && hiddenFromMapCount > 0 && ` (${hiddenFromMapCount} closed out, in List only)`}
            </span>
          </span>
          <div className="flex overflow-hidden rounded-full border border-black/15 dark:border-white/20">
            <button
              onClick={() => setViewMode("map")}
              className={cn(
                "px-3 py-1 text-sm font-medium transition-colors",
                viewMode === "map" ? "bg-blue-600 text-white dark:bg-blue-500" : "hover:bg-black/5 dark:hover:bg-white/10"
              )}
            >
              Map
            </button>
            <button
              onClick={() => setViewMode("list")}
              className={cn(
                "px-3 py-1 text-sm font-medium transition-colors",
                viewMode === "list" ? "bg-blue-600 text-white dark:bg-blue-500" : "hover:bg-black/5 dark:hover:bg-white/10"
              )}
            >
              List
            </button>
          </div>
        </div>
        </div>

        {showDesktopFilters && (
          <div className="absolute inset-x-4 top-full z-30 mt-1 max-h-[70vh] overflow-y-auto rounded-xl border border-black/15 bg-white p-4 shadow-lg lg:inset-x-6 dark:border-white/20 dark:bg-neutral-900">
        <div className="space-y-1">
          <label className="text-xs font-medium">Disposition</label>
          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => setDispositionFilter(new Set())}
              className={cn(
                "rounded-full border px-3 py-1 text-xs font-medium transition-colors",
                dispositionFilter.size === 0
                  ? "border-blue-600 bg-blue-600 text-white dark:border-blue-500 dark:bg-blue-500"
                  : "border-black/15 hover:bg-black/5 dark:border-white/20 dark:hover:bg-white/10"
              )}
            >
              All
            </button>
            <button
              onClick={() => toggleDisposition("")}
              className={cn(
                "flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors",
                dispositionFilter.has("")
                  ? "border-blue-600 bg-blue-600 text-white dark:border-blue-500 dark:bg-blue-500"
                  : "border-black/15 hover:bg-black/5 dark:border-white/20 dark:hover:bg-white/10"
              )}
            >
              <span className="inline-block h-2 w-2 rounded-full border border-black/20 dark:border-white/30" />
              No disposition
            </button>
            {filterDispositions.map((d) => (
              <button
                key={d.id}
                onClick={() => toggleDisposition(d.id)}
                className={cn(
                  "flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors",
                  dispositionFilter.has(d.id)
                    ? "border-blue-600 bg-blue-600 text-white dark:border-blue-500 dark:bg-blue-500"
                    : "border-black/15 hover:bg-black/5 dark:border-white/20 dark:hover:bg-white/10"
                )}
              >
                <span className="inline-block h-2 w-2 rounded-full" style={{ backgroundColor: d.color }} />
                {d.name}
              </button>
            ))}
          </div>
        </div>
        {listFilterSection && <div className="mt-3">{listFilterSection}</div>}
            <div className="mt-4 flex flex-wrap items-end gap-3">
          {canFilterByRep && (
            <div className="space-y-1">
              <label className="text-xs font-medium">Rep</label>
              <Select
                value={repFilter}
                onChange={(e) => {
                  setRepFilter(e.target.value);
                  setZipFilter([]);
                }}
                className="block"
              >
                <option value="all">All reps</option>
                {repOptions.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.id === currentUserId ? `${r.name} (me)` : r.name}
                  </option>
                ))}
              </Select>
              {loadingRepPreview && (
                <p className="text-xs text-black/50 dark:text-white/50">Loading…</p>
              )}
              {repPreviewError && (
                <p className="text-xs text-red-600 dark:text-red-400">{repPreviewError}</p>
              )}
            </div>
          )}

          <SearchableMultiSelect
            label="Zip"
            options={zipOptionsForRep}
            selected={zipFilter}
            onChange={setZipFilter}
            emptyMessage="No zips assigned yet"
          />

        <div className="space-y-1">
          <label className="text-xs font-medium">Created from</label>
          <Input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} className="block" />
        </div>
        <div className="space-y-1">
          <label className="text-xs font-medium">Created to</label>
          <Input type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} className="block" />
        </div>
        <div className="space-y-1">
          <label className="text-xs font-medium">Updated from</label>
          <Input type="date" value={updatedFrom} onChange={(e) => setUpdatedFrom(e.target.value)} className="block" />
        </div>
        <div className="space-y-1">
          <label className="text-xs font-medium">Updated to</label>
          <Input type="date" value={updatedTo} onChange={(e) => setUpdatedTo(e.target.value)} className="block" />
        </div>

            </div>
            <div className="mt-4 flex justify-end gap-2 border-t border-black/10 pt-3 dark:border-white/10">
              <Button type="button" variant="secondary" size="sm" onClick={handleClearFilters}>
                Clear filters
              </Button>
              <Button type="button" size="sm" onClick={() => setShowDesktopFilters(false)}>
                Done
              </Button>
            </div>
          </div>
        )}
      {showRerouteBanner && (
        <p className="mt-2 flex items-center justify-between gap-2 text-xs text-black/50 dark:text-white/50">
          <span>
            Reusing a previous route
            {rerouteDroppedCount > 0
              ? ` — ${rerouteLeadIds.length} of ${rerouteRequestedIds.length} stops still visible to you.`
              : "."}{" "}
            Hit Route to recalculate distances from where you are now — stop order stays the same.
          </span>
          <button type="button" onClick={() => setShowRerouteBanner(false)} className="shrink-0 underline">
            Dismiss
          </button>
        </p>
      )}
      {/* Its own line below the whole filter row (not nested inside the
          Rep filter item) so it can't throw off items-end alignment for
          every other filter in that row the way it did when nested
          inside the Rep field's own flex item. */}
      {canFilterByRep && repOptions.length === 0 && (
        <p className="mt-2 text-xs text-black/40 dark:text-white/40">
          {isAdmin ? (
            <>
              No reps have assigned zips yet — assign one in{" "}
              <a href="/admin/reps/manage" className="underline">
                Manage Reps
              </a>{" "}
              to filter by them here.
            </>
          ) : (
            "You're not on a team yet, so there's no one to filter by here — ask an admin to add you to a team."
          )}
        </p>
      )}
      </div>

      {/* relative + LeadsMap's absolute-inset-0 wrapper is deliberate, not
          h-full/w-full — a plain block div's height:100% doesn't reliably
          resolve against a flex-1 ancestor's flex-computed height (it's
          "definite" for flex layout purposes but not for percentage
          resolution on non-flex descendants), which was silently
          collapsing the map's real container to 0 height. Absolute
          positioning sizes directly off this containing block regardless
          of that quirk. */}
      <div className="relative flex-1">
        {fixLocationError && (
          <p className="absolute inset-x-0 top-0 z-10 bg-red-600 px-3 py-1.5 text-center text-xs font-medium text-white">
            {fixLocationError}
          </p>
        )}
        {/* Minimized route stays alive (state untouched) but out of the
            way — a slim full-width bar rather than a center-screen
            overlay, so the map/list underneath stays fully usable. Tap
            to reopen the full RouteResultPanel. */}
        {routeStops && isRouteMinimized && (
          <button
            type="button"
            onClick={() => setIsRouteMinimized(false)}
            className="absolute inset-x-0 top-0 z-10 bg-blue-600 px-3 py-1.5 text-center text-xs font-medium text-white dark:bg-blue-500"
          >
            Route: {visitedLeadIds.size} of {routeStops.filter((s) => s.leadId).length} stops —
            tap to reopen
          </button>
        )}
        {viewMode === "map" ? (
          <LeadsMap
            leads={mapLeads}
            dispositionById={dispositionById}
            specialListById={specialListById}
            apiKey={mapboxAccessToken}
            selectMode={selectMode}
            selectedLeadIds={selectedLeadIds}
            onSelectLead={setSelectedLeadId}
            onTogglePin={handleTogglePin}
            focusLeadId={focusLeadId}
            fixLocationLead={fixLocationLead}
            onConfirmFixLocation={handleConfirmFixLocation}
            onCancelFixLocation={() => setFixLocationLead(null)}
            onConfirmNewPin={handleConfirmNewPin}
          />
        ) : (
          <LeadsList
            leads={filteredLeads}
            dispositions={dispositions}
            dispositionById={dispositionById}
            specialLists={specialLists}
            onSelectLead={setSelectedLeadId}
          />
        )}
      </div>

      {/* Only in List mode — Map mode deliberately has no spacer (the map
          bleeds edge-to-edge under the fixed tab bar on purpose), but
          List is a normal scrolling flow and its last card was getting
          hidden behind the tab bar with nothing reserving space for it. */}
      {viewMode === "list" && <MobileTabBarSpacer />}

      {selectedLead && (
        <LeadDetailPanel
          key={selectedLead.id}
          lead={selectedLead}
          dispositions={selectedLead.special_list_id ? dispositions : regularDispositions}
          specialList={selectedLead.special_list_id ? (specialListById.get(selectedLead.special_list_id) ?? null) : null}
          appointmentFormFields={appointmentFormFields}
          isAdmin={isAdmin}
          canArchive={canArchive}
          doorKnockRadiusFeet={doorKnockRadiusFeet}
          onClose={() => setSelectedLeadId(null)}
          onDispositionSaved={(leadId, dispositionId) =>
            setLeadsState((prev) =>
              prev.map((l) => (l.id === leadId ? { ...l, disposition_id: dispositionId } : l))
            )
          }
          onPriorSaleDateSaved={(leadId, priorSaleDate) =>
            setLeadsState((prev) =>
              prev.map((l) => (l.id === leadId ? { ...l, prior_sale_date: priorSaleDate } : l))
            )
          }
          onLeadUpdated={(updatedLead) =>
            setLeadsState((prev) => prev.map((l) => (l.id === updatedLead.id ? updatedLead : l)))
          }
          onArchived={(leadId) => {
            setLeadsState((prev) => prev.filter((l) => l.id !== leadId));
            setSelectedLeadId(null);
          }}
          onFixLocation={handleFixLocation}
        />
      )}

      {showAddLead && (
        <AddLeadModal
          dispositions={regularDispositions}
          lockedLocation={newPinLocation}
          onClose={() => {
            setShowAddLead(false);
            setNewPinLocation(null);
          }}
          onAdded={(lead) => {
            setLeadsState((prev) => [lead, ...prev]);
            setShowAddLead(false);
            setNewPinLocation(null);
          }}
        />
      )}

      {routeStops && !isRouteMinimized && (
        <RouteResultPanel
          stops={routeStops}
          skippedCount={routeSkipped}
          routeId={routeId}
          visitedLeadIds={visitedLeadIds}
          onToggleVisited={handleToggleVisited}
          preserveOrder={routePreservesOrder}
          onSelectLead={setSelectedLeadId}
          onMinimize={() => setIsRouteMinimized(true)}
          onEndRoute={handleEndRoute}
        />
      )}
    </div>
  );
}
