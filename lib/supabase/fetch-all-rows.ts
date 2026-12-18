// Supabase/PostgREST caps any single response at 1000 rows by default
// (the project's "max rows" API setting) — it doesn't error, it just
// silently returns 1000 and stops, however many rows actually matched.
// Any .select() against a table that can plausibly grow past 1000 rows
// (leads, mainly, once a company's been canvassing a while) needs this
// instead of a bare query, or totals/lists quietly go wrong with no
// error anywhere to notice.
const PAGE_SIZE = 1000; // must stay <= the project's PostgREST "max rows"
const MAX_PAGES = 500; // safety bound against a non-paginable query
// Pages fetched at the same time. Small on purpose: several callers (the
// admin dashboard runs 7 at once) share the database's connection pool.
const CONCURRENCY = 3;

type PageResult<T> = { data: T[] | null; error: { message: string } | null };

// Fetches every page of a query, CONCURRENCY pages at a time instead of
// one after another, and stitches them back together in page order, so the
// result is the same array the old one-at-a-time loop produced. As before:
// it stops at the first short or empty page, and on an error it returns
// the pages before the failed one plus that error. The caller's query must
// have a deterministic order (end with a unique column such as id).
export async function fetchAllRows<T>(
  buildQuery: (from: number, to: number) => PromiseLike<PageResult<T>>
): Promise<{ data: T[]; error: { message: string } | null }> {
  const pages: PageResult<T>[] = [];
  let next = 0;
  // First page index known to be past the end (short/empty page or error).
  let stopAt = MAX_PAGES;

  async function worker() {
    while (next < stopAt) {
      const page = next++;
      const from = page * PAGE_SIZE;
      const res = await buildQuery(from, from + PAGE_SIZE - 1);
      pages[page] = res;
      if (res.error || !res.data || res.data.length < PAGE_SIZE) stopAt = Math.min(stopAt, page + 1);
    }
  }
  // The first page alone: most queries fit in one page, and then there's
  // nothing to fan out. Only a full first page starts the parallel workers.
  const first = await buildQuery(0, PAGE_SIZE - 1);
  pages[0] = first;
  next = 1;
  if (first.error || !first.data || first.data.length < PAGE_SIZE) stopAt = 1;
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));

  const all: T[] = [];
  for (let page = 0; page < pages.length; page++) {
    const res = pages[page];
    if (!res) break;
    if (res.error) return { data: all, error: res.error };
    if (!res.data || res.data.length === 0) break;
    all.push(...res.data);
    if (res.data.length < PAGE_SIZE) break;
  }
  return { data: all, error: null };
}
