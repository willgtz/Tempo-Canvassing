"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { cn } from "@/components/ui/cn";
import { useSwipe } from "@/lib/use-swipe";
import { blockAppliesOn, type AvailabilityBlock } from "@/lib/site-surveys/availability";
import { addDays, formatDateOnly, formatLongDay, formatRange, formatTime, laDate, laTime, laToUtc, minutesToTime, timeToMinutes } from "@/lib/site-surveys/time";
import { LIST_DAYS, monthGridStart, rangeFor, rangeKey, weekStart, type Filter, type View } from "@/lib/site-surveys/calendar-range";
import { STATUS_COLOR, STATUS_LABEL, SURVEY_STATUSES, type SurveyStatus, type SurveyViewerKind } from "@/lib/site-surveys/types";
import { listSurveys, searchSurveys, type SurveyListItem } from "../actions";
import { BlockSheet } from "./availability-client";
import { EmailDot, StatusChip, surveyAddress, useSurveyChanges } from "./bits";
import { NewSurveySheet } from "./new-survey";
import { Sheet } from "./sheet";
import { SurveyDetailSheet } from "./survey-detail";

// The filter menu: everything, one status, or the Unlinked / Needs review lists.
type MenuValue = Filter | SurveyStatus;

// Like the appointments calendar: the full 24 hours, scrolled inside the
// calendar, opening at the earliest survey (7 AM on an empty day).
const DAY_START = 0;
const DAY_END = 24;
const HOUR_PX = 60;
const DEFAULT_SCROLL_HOUR = 7;

// "Dec 13 – 19", or "Dec 27 – Jan 2" across months.
function shortWeek(start: string): string {
  const md = (d: string) => new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(`${d}T12:00:00Z`));
  const end = addDays(start, 6);
  return `${md(start)} – ${start.slice(0, 7) === end.slice(0, 7) ? Number(end.slice(8)) : md(end)}`;
}


// The survey calendar: day (as a list or timeline), week, month and all
// upcoming, color-coded by status. Admins and the tech manage it; reps get
// it read-only with just their own surveys.
// What the page already loaded on the server for the opening view (today,
// Day, all), so the calendar can show it without a second round trip.
export type SurveyCalendarSeed = {
  key: string;
  items: SurveyListItem[];
  blocks: AvailabilityBlock[];
  technicianId: string | null;
  // Server time it was loaded (ms). Back/forward can replay an old page,
  // so an old seed is ignored and the calendar fetches fresh data instead.
  at: number;
};

export function SurveyCalendar({
  viewer,
  initialSurveyId,
  today,
  initial,
}: {
  viewer: SurveyViewerKind;
  initialSurveyId: string | null;
  today: string;
  initial?: SurveyCalendarSeed;
}) {
  const router = useRouter();
  // Opens on today's surveys as a list; the hour grid is one tap away.
  const [view, setView] = useState<View>("day");
  const [dayMode, setDayMode] = useState<"list" | "timeline">("list");
  // Reps see only surveys they close (RLS) and can't add, block or filter
  // by Unlinked / Needs review. Rescheduling happens in the detail sheet.
  const readOnly = viewer === "rep";
  const [anchor, setAnchor] = useState(today);
  const [filter, setFilter] = useState<Filter>("all");
  const [status, setStatus] = useState<SurveyStatus | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SurveyListItem[] | null>(null);
  const [items, setItems] = useState<SurveyListItem[]>(initial?.items ?? []);
  const [blocks, setBlocks] = useState<AvailabilityBlock[]>(initial?.blocks ?? []);
  const [technicianId, setTechnicianId] = useState<string | null>(initial?.technicianId ?? null);
  const [loading, setLoading] = useState(!initial);
  const [openId, setOpenId] = useState<string | null>(initialSurveyId);
  const [creating, setCreating] = useState(false);
  const [slotMenu, setSlotMenu] = useState<{ date: string; time: string } | null>(null);
  const [blocking, setBlocking] = useState<{ date: string; time?: string } | null>(null);
  // Which range the loaded items belong to, so the auto-scroll never uses
  // the previous day's surveys.
  const [loadedKey, setLoadedKey] = useState<string | null>(initial?.key ?? null);
  // The seed is used at most once, for the first load only.
  const seedKey = useRef<string | null>(initial?.key ?? null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const scrolledFor = useRef<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const { from, to } = rangeFor(view, anchor, today, status);
    const res = await listSurveys({ from: laToUtc(from, "00:00").toISOString(), to: laToUtc(to, "00:00").toISOString(), filter });
    setItems(res.items);
    setBlocks(res.blocks);
    setTechnicianId(res.technicianId);
    setLoadedKey(rangeKey(view, anchor, filter, status));
    setLoading(false);
  }, [view, anchor, filter, today, status]);

  useEffect(() => {
    // First load: skip the fetch if the page already loaded this exact
    // range in the last 30 seconds.
    const seeded = seedKey.current;
    seedKey.current = null;
    if (seeded && seeded === rangeKey(view, anchor, filter, status) && initial && Math.abs(Date.now() - initial.at) < 30_000) return;
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- view/anchor/filter/status are already load's deps
  }, [load]);
  // Search runs across every survey, a moment after typing stops.
  const term = query.trim();
  useEffect(() => {
    if (term.length < 2) return;
    let live = true;
    const t = setTimeout(() => void searchSurveys(term).then((r) => live && setResults(r)), 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [term]);
  const searching = searchOpen && term.length >= 2;

  useSurveyChanges(() => {
    void load();
    if (searching) void searchSurveys(term).then(setResults);
  });

  // One status picked: only those surveys (Canceled ones then show too).
  const shown = useMemo(() => (status ? items.filter((i) => i.survey.status === status) : items), [items, status]);
  const showCanceled = status === "canceled";

  const byDate = useMemo(() => {
    const map = new Map<string, SurveyListItem[]>();
    for (const i of shown) {
      const d = laDate(new Date(i.survey.scheduled_start));
      map.set(d, [...(map.get(d) ?? []), i]);
    }
    return map;
  }, [shown]);

  // Scroll to the earliest survey once per day/week shown (not on every
  // live refresh, so it doesn't jump while someone is looking).
  useEffect(() => {
    const key = rangeKey(view, anchor, filter, status);
    const el = scrollRef.current;
    if (!el || loadedKey !== key || scrolledFor.current === `${key}|${dayMode}`) return;
    scrolledFor.current = `${key}|${dayMode}`;
    if (filter !== "all" || view === "month" || view === "list" || (view === "day" && dayMode === "list")) {
      el.scrollTop = 0;
      return;
    }
    const live = shown.filter((i) => showCanceled || i.survey.status !== "canceled");
    if (view === "week" && !window.matchMedia("(min-width: 640px)").matches) {
      const first = el.querySelector<HTMLElement>('[data-has-surveys="true"]');
      el.scrollTop = first ? first.offsetTop - el.offsetTop : 0;
      return;
    }
    const relevant = view === "day" ? live.filter((i) => laDate(new Date(i.survey.scheduled_start)) === anchor) : live;
    const minutes = relevant.map((i) => timeToMinutes(laTime(new Date(i.survey.scheduled_start))));
    const hour = minutes.length ? Math.floor(Math.min(...minutes) / 60) : DEFAULT_SCROLL_HOUR;
    const top = Math.max(0, hour * HOUR_PX - (view === "day" ? 8 : 0));
    // Set now and again after layout settles (Safari can drop the first one).
    el.scrollTop = top;
    requestAnimationFrame(() => {
      if (scrolledFor.current === `${key}|${dayMode}` && el.scrollTop === 0) el.scrollTop = top;
    });
  }, [loadedKey, shown, showCanceled, view, anchor, filter, status, dayMode]);

  const step = (dir: -1 | 1) => {
    if (view === "day") setAnchor(addDays(anchor, dir));
    else if (view === "week") setAnchor(addDays(anchor, 7 * dir));
    else {
      const [y, m] = anchor.split("-").map(Number);
      const d = new Date(Date.UTC(y, m - 1 + dir, 1));
      setAnchor(d.toISOString().slice(0, 10));
    }
  };
  // Swipe the calendar left/right to go to the next/previous day, week or month.
  const swipe = useSwipe((d) => step(d), filter === "all" && view !== "list" && !searchOpen);

  const title =
    view === "day"
      ? formatLongDay(laToUtc(anchor, "12:00"))
      : view === "week"
        ? `${formatDateOnly(weekStart(anchor))} – ${formatDateOnly(addDays(weekStart(anchor), 6))}`
        : new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${anchor.slice(0, 7)}-15T12:00:00Z`));

  const shortTitle =
    view === "day"
      ? new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(`${anchor}T12:00:00Z`))
      : view === "week"
        ? shortWeek(weekStart(anchor))
        : new Intl.DateTimeFormat("en-US", { month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${anchor.slice(0, 7)}-15T12:00:00Z`));

  const NAV_BTN = "flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-black/10 hover:bg-black/5 active:bg-black/10 dark:border-white/15 dark:hover:bg-white/10";

  return (
    <div className="mx-auto flex min-h-0 w-full max-w-6xl flex-1 flex-col gap-1.5 px-2 pb-1 pt-2 sm:px-3 md:gap-2 md:px-6 md:pb-3 md:pt-3">
      {/* One row at every width. Below tablet width (md) the labels shorten and the view
          and filter switchers become small menus so everything fits; Today
          shows there only when you've moved off today. */}
      {searchOpen ? (
        <div className="flex items-center gap-2">
          <input
            autoFocus
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search name, address, phone, email, closer…"
            className="h-9 min-w-0 flex-1 rounded-full border border-black/15 bg-transparent px-3.5 text-base outline-none focus:border-blue-600 md:text-sm dark:border-white/20"
          />
          <button
            type="button"
            onClick={() => {
              setSearchOpen(false);
              setQuery("");
              setResults(null);
            }}
            className="shrink-0 px-1 text-sm font-medium text-blue-600 dark:text-blue-400"
          >
            Cancel
          </button>
        </div>
      ) : (
      <div className="flex items-center gap-1 md:gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-0.5">
          {filter === "all" && view === "list" ? (
            <p className="min-w-0 truncate text-sm font-semibold">{status ? STATUS_LABEL[status] : "Upcoming"}</p>
          ) : filter === "all" ? (
            <>
              <button type="button" onClick={() => step(-1)} className={NAV_BTN} aria-label="Previous">
                <ChevronIcon dir="left" />
              </button>
              <button
                type="button"
                onClick={() => setAnchor(today)}
                className={cn("h-9 shrink-0 rounded-full border border-black/15 px-3 text-xs font-medium dark:border-white/20", anchor === today && "hidden md:block")}
              >
                Today
              </button>
              <button type="button" onClick={() => step(1)} className={NAV_BTN} aria-label="Next">
                <ChevronIcon dir="right" />
              </button>
              <p className="ml-0.5 min-w-0 truncate text-sm font-semibold">
                <span className="md:hidden">{shortTitle}</span>
                <span className="hidden md:inline">{title}</span>
              </p>
            </>
          ) : (
            <p className="min-w-0 truncate text-sm font-semibold">{filter === "unlinked" ? "Unlinked" : "Needs review"}</p>
          )}
          {loading && <span className="ml-1 hidden shrink-0 text-[11px] text-black/40 md:inline dark:text-white/40">Loading…</span>}
        </div>
        <div className="hidden shrink-0 rounded-full border border-black/15 p-0.5 md:inline-flex dark:border-white/20">
          {VIEWS.map((v) => (
            <button
              key={v}
              type="button"
              onClick={() => {
                setView(v);
                setFilter("all");
              }}
              className={cn(
                "h-7 rounded-full px-2.5 text-xs font-medium capitalize",
                view === v && filter === "all" ? "bg-black text-white dark:bg-white dark:text-black" : "text-black/70 dark:text-white/70"
              )}
            >
              {v}
            </button>
          ))}
        </div>
        {view === "day" && filter === "all" && (
          <div className="hidden shrink-0 rounded-full border border-black/15 p-0.5 md:inline-flex dark:border-white/20">
            {(["list", "timeline"] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setDayMode(m)}
                aria-label={m === "list" ? "Day as a list" : "Day as a timeline"}
                title={m === "list" ? "List" : "Timeline"}
                className={cn(
                  "flex h-7 w-8 items-center justify-center rounded-full",
                  dayMode === m ? "bg-black text-white dark:bg-white dark:text-black" : "text-black/60 dark:text-white/60"
                )}
              >
                {m === "list" ? <ListIcon /> : <ClockIcon />}
              </button>
            ))}
          </div>
        )}
        <div className="md:hidden">
          <Menu
            label={<span className="capitalize">{filter !== "all" ? "View" : view === "list" ? "All" : view}</span>}
            active={false}
            value={filter !== "all" ? null : view === "day" ? `day-${dayMode}` : view}
            options={PHONE_VIEW_OPTIONS}
            onChange={(v) => {
              if (v === "day-list" || v === "day-timeline") {
                setView("day");
                setDayMode(v === "day-list" ? "list" : "timeline");
              } else setView(v as View);
              setFilter("all");
            }}
          />
        </div>
        <Menu
          label={
            <>
              <FunnelIcon />
              <span className={cn("max-w-[7rem] truncate", (status ?? filter) === "all" && "hidden md:inline")}>{MENU_LABEL[status ?? filter]}</span>
            </>
          }
          active={(status ?? filter) !== "all"}
          value={status ?? filter}
          options={readOnly ? MENU_OPTIONS.filter((o) => o.value !== "unlinked" && o.value !== "review") : MENU_OPTIONS}
          onChange={(v) => {
            const m = v as MenuValue;
            if (m === "all" || m === "unlinked" || m === "review") {
              setFilter(m);
              setStatus(null);
            } else {
              setFilter("all");
              setStatus(m);
            }
          }}
        />
        <button
          type="button"
          onClick={() => setSearchOpen(true)}
          aria-label="Search surveys"
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-black/15 dark:border-white/20"
        >
          <SearchIcon />
        </button>
        {!readOnly && (
        <button
          type="button"
          onClick={() => setCreating(true)}
          aria-label="New survey"
          className="flex h-8 min-w-8 shrink-0 items-center justify-center rounded-full bg-blue-600 px-2 text-sm font-semibold text-white active:bg-blue-700 md:px-3.5 md:text-xs md:text-sm"
        >
          +<span className="hidden md:inline">&nbsp;New Survey</span>
        </button>
        )}
      </div>
      )}

      {searchOpen ? (
        <div className="min-h-0 flex-1 overflow-y-auto">
          {!searching ? (
            <p className="py-2 text-sm text-black/50 dark:text-white/50">Type at least 2 letters. Searches every survey, past and future.</p>
          ) : results === null ? (
            <p className="py-2 text-sm text-black/50 dark:text-white/50">Searching…</p>
          ) : (
            <>
              <p className="pb-1.5 text-xs text-black/50 dark:text-white/50">
                {results.length === 100 ? "First 100 matches" : `${results.length} match${results.length === 1 ? "" : "es"}`}, newest first
              </p>
              <SurveyList items={results} loading={false} onOpen={setOpenId} empty="No surveys match." />
            </>
          )}
        </div>
      ) : filter !== "all" ? (
        <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto">
          <SurveyList items={items} loading={loading} onOpen={setOpenId} empty={filter === "unlinked" ? "No unlinked surveys." : "Nothing needs review."} />
        </div>
      ) : (
        <>
          <div ref={scrollRef} {...swipe} className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
            {view === "day" && dayMode === "list" && (
              <DayList items={byDate.get(anchor) ?? []} loading={loading} showCanceled={showCanceled} onOpen={setOpenId} />
            )}
            {view === "day" && dayMode === "timeline" && (
              <DayColumn
                date={anchor}
                items={byDate.get(anchor) ?? []}
                blocks={blocks}
                onOpen={setOpenId}
                onEmptyTap={readOnly ? undefined : (time) => setSlotMenu({ date: anchor, time })}
                showCanceled={showCanceled}
              />
            )}
            {view === "week" && (
              <>
                <div className="hidden sm:block">
                  <div className="sticky top-0 z-10 grid grid-cols-[3rem_repeat(7,minmax(0,1fr))] gap-1 bg-white pb-1 dark:bg-neutral-950">
                    <div />
                    {Array.from({ length: 7 }, (_, i) => addDays(weekStart(anchor), i)).map((d) => (
                      <button
                        key={d}
                        type="button"
                        onClick={() => {
                          setAnchor(d);
                          setView("day");
                        }}
                        className={cn("w-full rounded py-1 text-center text-xs font-medium", d === today && "bg-blue-600 text-white")}
                      >
                        {formatDateOnly(d)}
                      </button>
                    ))}
                  </div>
                  <div className="grid grid-cols-[3rem_repeat(7,minmax(0,1fr))] gap-1">
                    <HourGutter date={weekStart(anchor)} />
                    {Array.from({ length: 7 }, (_, i) => addDays(weekStart(anchor), i)).map((d) => (
                      <DayColumn
                        key={d}
                        date={d}
                        items={byDate.get(d) ?? []}
                        blocks={blocks}
                        onOpen={setOpenId}
                        onEmptyTap={readOnly ? undefined : (time) => setSlotMenu({ date: d, time })}
                        showCanceled={showCanceled}
                        compact
                      />
                    ))}
                  </div>
                </div>
                <div className="space-y-3 sm:hidden">
                  {Array.from({ length: 7 }, (_, i) => addDays(weekStart(anchor), i)).map((d) => {
                    const dayItems = byDate.get(d) ?? [];
                    return (
                      <div key={d} data-has-surveys={dayItems.some((x) => showCanceled || x.survey.status !== "canceled") ? "true" : "false"}>
                        <p className={cn("mb-1 text-xs font-semibold", d === today ? "text-blue-600 dark:text-blue-400" : "text-black/60 dark:text-white/60")}>
                          {formatDateOnly(d)}
                          {d === today ? " · Today" : ""}
                        </p>
                        <SurveyList items={dayItems} loading={false} onOpen={setOpenId} empty="—" dense />
                      </div>
                    );
                  })}
                </div>
              </>
            )}
            {view === "list" && <UpcomingList items={shown} loading={loading} today={today} onOpen={setOpenId} status={status} />}
            {view === "month" && (
              <MonthGrid
                anchor={anchor}
                today={today}
                byDate={byDate}
                showCanceled={showCanceled}
                onPick={(d) => {
                  setAnchor(d);
                  setView("day");
                }}
              />
            )}
          </div>
          <Legend />
        </>
      )}

      {slotMenu && (
        <Sheet title={`${formatDateOnly(slotMenu.date)} · ${formatTime(laToUtc(slotMenu.date, slotMenu.time))}`} onClose={() => setSlotMenu(null)}>
          <div className="space-y-2">
            <Button
              type="button"
              size="lg"
              className="w-full"
              onClick={() => {
                setSlotMenu(null);
                setCreating(true);
              }}
            >
              New survey
            </Button>
            {technicianId && (
              <Button
                type="button"
                variant="secondary"
                size="lg"
                className="w-full"
                onClick={() => {
                  setBlocking({ date: slotMenu.date, time: slotMenu.time });
                  setSlotMenu(null);
                }}
              >
                Block this time
              </Button>
            )}
          </div>
        </Sheet>
      )}
      {blocking && technicianId && (
        <BlockSheet
          technicianId={technicianId}
          defaultDate={blocking.date}
          defaultStart={blocking.time}
          onClose={() => setBlocking(null)}
          onSaved={() => {
            setBlocking(null);
            void load();
            router.refresh();
          }}
        />
      )}
      {creating && (
        <NewSurveySheet
          onClose={() => setCreating(false)}
          onBooked={(id) => {
            setCreating(false);
            void load();
            setOpenId(id);
          }}
        />
      )}
      {openId && <SurveyDetailSheet surveyId={openId} onClose={() => setOpenId(null)} onChanged={() => void load()} />}
    </div>
  );
}

const VIEWS = ["day", "week", "month", "list"] as const;

const PHONE_VIEW_OPTIONS = [
  { value: "day-list", label: "Day · list" },
  { value: "day-timeline", label: "Day · timeline" },
  { value: "week", label: "Week" },
  { value: "month", label: "Month" },
  { value: "list", label: "All upcoming" },
];

function ListIcon() {
  return (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" className="h-4 w-4" aria-hidden>
      <path d="M7 5h10M7 10h10M7 15h10M3 5h.01M3 10h.01M3 15h.01" />
    </svg>
  );
}

function ClockIcon() {
  return (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" className="h-4 w-4" aria-hidden>
      <circle cx="10" cy="10" r="7" />
      <path d="M10 6v4l2.5 2" />
    </svg>
  );
}

// One day's surveys as a list, in time order.
function DayList({
  items,
  loading,
  showCanceled,
  onOpen,
}: {
  items: SurveyListItem[];
  loading: boolean;
  showCanceled: boolean;
  onOpen: (id: string) => void;
}) {
  const list = showCanceled ? items : items.filter((i) => i.survey.status !== "canceled");
  const canceled = showCanceled ? [] : items.filter((i) => i.survey.status === "canceled");
  if (loading && list.length === 0) return <p className="py-2 text-sm text-black/50 dark:text-white/50">Loading…</p>;
  return (
    <div className="space-y-2 pb-2">
      {list.length > 0 && (
        <p className="text-xs text-black/50 dark:text-white/50">
          {list.length} survey{list.length === 1 ? "" : "s"}
        </p>
      )}
      <SurveyList items={list} loading={false} onOpen={onOpen} empty="No surveys this day." />
      {canceled.length > 0 && (
        <p className="text-xs text-black/40 dark:text-white/40">
          {canceled.length} canceled: {canceled.map((c) => c.survey.customer_name ?? "Customer").join(", ")}
        </p>
      )}
    </div>
  );
}

const MENU_LABEL: Record<MenuValue, string> = { all: "All", unlinked: "Unlinked", review: "Needs review", ...STATUS_LABEL };
const MENU_OPTIONS: { value: MenuValue; label: string; color?: string; divider?: boolean }[] = [
  { value: "all", label: "All" },
  ...SURVEY_STATUSES.map((st) => ({ value: st, label: STATUS_LABEL[st], color: STATUS_COLOR[st] })),
  { value: "unlinked", label: "Unlinked", divider: true },
  { value: "review", label: "Needs review" },
];

function FunnelIcon() {
  return (
    <svg viewBox="0 0 20 20" fill="currentColor" className="h-3.5 w-3.5 shrink-0" aria-hidden>
      <path d="M3 4.5A1.5 1.5 0 0 1 4.5 3h11A1.5 1.5 0 0 1 17 4.5v1.1a1.5 1.5 0 0 1-.44 1.06L12 11.2v4.3a1 1 0 0 1-1.45.9l-2-1A1 1 0 0 1 8 14.5v-3.3L3.44 6.66A1.5 1.5 0 0 1 3 5.6V4.5Z" />
    </svg>
  );
}

function SearchIcon() {
  return (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={2} className="h-4 w-4" aria-hidden>
      <circle cx="8.5" cy="8.5" r="5.5" />
      <path d="m13 13 4 4" strokeLinecap="round" />
    </svg>
  );
}

// A small custom menu rather than a native <select>: iOS zooms the page in
// on selects with text under 16px.
function Menu({
  label,
  active,
  value,
  options,
  onChange,
}: {
  label: React.ReactNode;
  active: boolean;
  value: string | null;
  options: { value: string; label: string; color?: string; divider?: boolean }[];
  onChange: (v: string) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        className={cn(
          "flex h-8 items-center gap-1 rounded-full border px-2.5 text-xs font-medium",
          active ? "border-blue-600 bg-blue-600 text-white" : "border-black/15 dark:border-white/20"
        )}
      >
        {label}
        <span className="text-[9px] opacity-70">▼</span>
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-20" onClick={() => setOpen(false)} />
          <div
            role="menu"
            className="absolute right-0 z-30 mt-1 max-h-[70dvh] w-44 overflow-y-auto rounded-xl border border-black/10 bg-white py-1 shadow-lg dark:border-white/15 dark:bg-neutral-900"
          >
            {options.map((o) => (
              <button
                key={o.value}
                type="button"
                role="menuitem"
                onClick={() => {
                  onChange(o.value);
                  setOpen(false);
                }}
                className={cn(
                  "flex w-full items-center gap-2 px-3 py-2.5 text-left text-sm active:bg-black/5 dark:active:bg-white/10",
                  o.divider && "border-t border-black/10 dark:border-white/10",
                  value === o.value && "font-semibold text-blue-600 dark:text-blue-400"
                )}
              >
                {o.color && <span className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: o.color }} />}
                {o.label}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function Legend() {
  const entries: [string, string][] = [
    ["Scheduled", STATUS_COLOR.scheduled],
    ["Rescheduled", STATUS_COLOR.rescheduled],
    ["Completed", STATUS_COLOR.completed],
    ["Not Home", STATUS_COLOR.not_home],
    ["Unable to Reach", STATUS_COLOR.unable_to_reach],
    ["Need Access", STATUS_COLOR.need_access],
    ["Canceled", STATUS_COLOR.canceled],
  ];
  return (
    <div className="flex gap-x-3 gap-y-1 overflow-x-auto whitespace-nowrap pt-0.5 text-[11px] text-black/60 [scrollbar-width:none] md:flex-wrap md:pt-1 dark:text-white/60">
      {entries.map(([label, color]) => (
        <span key={label} className="inline-flex shrink-0 items-center gap-1">
          <span className="h-2.5 w-2.5 rounded-sm" style={{ background: color }} />
          {label}
        </span>
      ))}
      <span className="inline-flex shrink-0 items-center gap-1">
        <span className="h-2.5 w-2.5 rounded-sm bg-[repeating-linear-gradient(45deg,#9ca3af55,#9ca3af55_3px,transparent_3px,transparent_6px)]" />
        Blocked
      </span>
    </div>
  );
}

function HourGutter({ date }: { date: string }) {
  return (
    <div className="relative" style={{ height: (DAY_END - DAY_START) * HOUR_PX }}>
      {Array.from({ length: DAY_END - DAY_START }, (_, i) => (
        <span key={i} className="absolute right-1 text-[10px] text-black/40 dark:text-white/40" style={{ top: i * HOUR_PX + 2 }}>
          {formatTime(laToUtc(date, minutesToTime((DAY_START + i) * 60))).replace(":00", "")}
        </span>
      ))}
    </div>
  );
}

function DayColumn({
  date,
  items,
  blocks,
  onOpen,
  onEmptyTap,
  compact = false,
  showCanceled = false,
}: {
  date: string;
  items: SurveyListItem[];
  blocks: AvailabilityBlock[];
  onOpen: (id: string) => void;
  onEmptyTap?: (time: string) => void;
  compact?: boolean;
  showCanceled?: boolean;
}) {
  const hours = Array.from({ length: DAY_END - DAY_START }, (_, i) => DAY_START + i);
  const dayStartMs = laToUtc(date, minutesToTime(DAY_START * 60)).getTime();
  const pos = (iso: string) => ((new Date(iso).getTime() - dayStartMs) / 3600000) * HOUR_PX;
  const dayBlocks = blocks
    .filter((b) => blockAppliesOn(b, date))
    .map((b) => {
      const s = b.start_time ? timeToMinutes(b.start_time) : DAY_START * 60;
      const e = b.end_time ? timeToMinutes(b.end_time) : DAY_END * 60;
      return { top: ((s - DAY_START * 60) / 60) * HOUR_PX, height: ((e - s) / 60) * HOUR_PX, label: b.start_time ? "Blocked" : "Blocked all day" };
    });
  const visible = showCanceled ? items : items.filter((i) => i.survey.status !== "canceled");
  const canceled = showCanceled ? [] : items.filter((i) => i.survey.status === "canceled");

  return (
    <div className={cn("relative rounded-xl border border-black/10 dark:border-white/10", compact ? "overflow-hidden" : "")} style={{ height: hours.length * HOUR_PX }}>
      {hours.map((h, i) => (
        <button
          key={h}
          type="button"
          onClick={() => onEmptyTap?.(minutesToTime(h * 60))}
          disabled={!onEmptyTap}
          className="absolute inset-x-0 border-t border-black/5 text-left enabled:hover:bg-black/[0.02] dark:border-white/5 dark:enabled:hover:bg-white/[0.03]"
          style={{ top: i * HOUR_PX, height: HOUR_PX }}
          aria-label={`${h}:00`}
        >
          {!compact && <span className="absolute left-1.5 top-0.5 text-[10px] text-black/40 dark:text-white/40">{formatTime(laToUtc(date, minutesToTime(h * 60)))}</span>}
        </button>
      ))}
      {dayBlocks.map((b, i) => (
        <div
          key={i}
          className="pointer-events-none absolute inset-x-0 bg-[repeating-linear-gradient(45deg,#9ca3af33,#9ca3af33_6px,transparent_6px,transparent_12px)]"
          style={{ top: Math.max(0, b.top), height: b.height }}
        >
          {!compact && <span className="absolute right-2 top-0.5 text-[10px] font-medium text-black/50 dark:text-white/50">{b.label}</span>}
        </div>
      ))}
      {visible.map(({ survey: s, closerName, conflict, email }) => {
        const top = pos(s.scheduled_start);
        const height = Math.max(28, pos(s.scheduled_end) - top - 2);
        return (
          <button
            key={s.id}
            type="button"
            onClick={() => onOpen(s.id)}
            className={cn(
              "absolute overflow-hidden rounded-lg px-2 py-1 text-left text-white shadow-sm active:opacity-80",
              compact ? "inset-x-0.5" : "left-14 right-2",
              conflict && "ring-2 ring-red-500 ring-offset-1"
            )}
            style={{ top: Math.max(0, top), height, background: STATUS_COLOR[s.status] }}
          >
            <span className="flex items-center gap-1 text-[11px] font-semibold">
              {formatTime(s.scheduled_start)}
              {conflict && <span title="Conflict">⚠</span>}
              {s.tech_override && <span title="Tech override">★</span>}
              <span className="ml-auto rounded bg-white/90 px-0.5">
                <EmailDot state={email} />
              </span>
            </span>
            <span className="block truncate text-xs">{s.customer_name ?? "Customer"}</span>
            {!compact && (
              <span className="block truncate text-[10px] opacity-90">
                {s.appointment_id ? closerName ?? "" : "Unlinked"} · {surveyAddress(s)}
              </span>
            )}
          </button>
        );
      })}
      {!compact && canceled.length > 0 && (
        <div className="absolute bottom-1 left-14 right-2 truncate text-[10px] text-black/40 dark:text-white/40">
          {canceled.length} canceled: {canceled.map((c) => c.survey.customer_name).join(", ")}
        </div>
      )}
    </div>
  );
}

function SurveyList({
  items,
  loading,
  onOpen,
  empty,
  dense = false,
}: {
  items: SurveyListItem[];
  loading: boolean;
  onOpen: (id: string) => void;
  empty: string;
  dense?: boolean;
}) {
  if (loading && items.length === 0) return <p className="text-sm text-black/50 dark:text-white/50">Loading…</p>;
  if (items.length === 0) return <p className="text-sm text-black/40 dark:text-white/40">{empty}</p>;
  return (
    <ul className="space-y-1.5">
      {items.map(({ survey: s, closerName, conflict, email }) => (
        <li key={s.id}>
          <button
            type="button"
            onClick={() => onOpen(s.id)}
            className={cn(
              "flex w-full items-center gap-3 rounded-xl border border-black/10 text-left active:bg-black/5 dark:border-white/10 dark:active:bg-white/5",
              dense ? "p-2" : "p-3"
            )}
          >
            <span className="h-10 w-1.5 shrink-0 rounded-full" style={{ background: STATUS_COLOR[s.status] }} />
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-2">
                <span className="truncate text-sm font-medium">{s.customer_name ?? "Customer"}</span>
                <StatusChip status={s.status} reason={s.need_access_reason} />
                {conflict && <span className="text-[11px] font-medium text-red-600">Conflict</span>}
              </span>
              <span className="block text-xs text-black/60 dark:text-white/60">
                {formatDateOnly(laDate(new Date(s.scheduled_start)))} · {formatRange(s.scheduled_start, s.scheduled_end)}
                {s.appointment_id ? (closerName ? ` · ${closerName}` : "") : " · Unlinked"}
              </span>
              <span className="block truncate text-xs text-black/50 dark:text-white/50">{surveyAddress(s)}</span>
            </span>
            <EmailDot state={email} />
          </button>
        </li>
      ))}
    </ul>
  );
}

// Every upcoming survey (canceled ones left out), grouped by day. With a
// status picked: every survey with that status, 180 days back and forward.
function UpcomingList({
  items,
  loading,
  today,
  onOpen,
  status,
}: {
  items: SurveyListItem[];
  loading: boolean;
  today: string;
  onOpen: (id: string) => void;
  status: SurveyStatus | null;
}) {
  const live = status ? items : items.filter((i) => i.survey.status !== "canceled");
  if (loading && live.length === 0) return <p className="py-2 text-sm text-black/50 dark:text-white/50">Loading…</p>;
  if (live.length === 0)
    return <p className="py-2 text-sm text-black/40 dark:text-white/40">{status ? `No ${STATUS_LABEL[status]} surveys.` : "No upcoming surveys."}</p>;
  const days: [string, SurveyListItem[]][] = [];
  for (const i of live) {
    const d = laDate(new Date(i.survey.scheduled_start));
    const last = days[days.length - 1];
    if (last && last[0] === d) last[1].push(i);
    else days.push([d, [i]]);
  }
  return (
    <div className="space-y-3 pb-2">
      <p className="text-xs text-black/50 dark:text-white/50">
        {status
          ? `${live.length} ${STATUS_LABEL[status]} survey${live.length === 1 ? "" : "s"} (past and next ${LIST_DAYS} days)`
          : `${live.length} upcoming survey${live.length === 1 ? "" : "s"} (next ${LIST_DAYS} days)`}
      </p>
      {days.map(([d, list]) => (
        <section key={d}>
          <p
            className={cn(
              "sticky top-0 z-10 bg-white py-1 text-xs font-semibold dark:bg-neutral-950",
              d === today ? "text-blue-600 dark:text-blue-400" : d === addDays(today, 1) ? "" : "text-black/60 dark:text-white/60"
            )}
          >
            {formatLongDay(laToUtc(d, "12:00"))}
            {d === today ? " · Today" : d === addDays(today, 1) ? " · Tomorrow" : ""}
            <span className="ml-1 font-normal text-black/40 dark:text-white/40">({list.length})</span>
          </p>
          <SurveyList items={list} loading={false} onOpen={onOpen} empty="" dense />
        </section>
      ))}
    </div>
  );
}

function MonthGrid({
  anchor,
  today,
  byDate,
  showCanceled,
  onPick,
}: {
  anchor: string;
  today: string;
  byDate: Map<string, SurveyListItem[]>;
  showCanceled: boolean;
  onPick: (d: string) => void;
}) {
  const start = monthGridStart(anchor);
  const month = anchor.slice(0, 7);
  return (
    <div className="grid grid-cols-7 gap-px overflow-hidden rounded-xl border border-black/10 bg-black/10 dark:border-white/10 dark:bg-white/10">
      {["S", "M", "T", "W", "T", "F", "S"].map((d, i) => (
        <div key={i} className="bg-white py-1 text-center text-[11px] font-medium text-black/50 dark:bg-neutral-950 dark:text-white/50">
          {d}
        </div>
      ))}
      {Array.from({ length: 42 }, (_, i) => addDays(start, i)).map((d) => {
        const list = (byDate.get(d) ?? []).filter((x) => showCanceled || x.survey.status !== "canceled");
        return (
          <button
            key={d}
            type="button"
            onClick={() => onPick(d)}
            className={cn("flex min-h-[4.2rem] flex-col items-start gap-0.5 bg-white p-1 text-left dark:bg-neutral-950", d.slice(0, 7) !== month && "opacity-40")}
          >
            <span className={cn("rounded-full px-1.5 text-xs font-medium", d === today && "bg-blue-600 text-white")}>{Number(d.slice(8))}</span>
            <span className="flex flex-wrap gap-0.5">
              {list.slice(0, 6).map((x) => (
                <span key={x.survey.id} className="h-2 w-2 rounded-full" style={{ background: STATUS_COLOR[x.survey.status] }} />
              ))}
            </span>
            {list.length > 0 && <span className="text-[10px] text-black/60 dark:text-white/60">{list.length}</span>}
          </button>
        );
      })}
    </div>
  );
}

function ChevronIcon({ dir }: { dir: "left" | "right" }) {
  return (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" className="h-5 w-5" aria-hidden>
      <path d={dir === "left" ? "M12.5 4.5 7 10l5.5 5.5" : "M7.5 4.5 13 10l-5.5 5.5"} />
    </svg>
  );
}
