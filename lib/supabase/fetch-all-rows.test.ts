import { describe, expect, it } from "vitest";
import { fetchAllRows } from "./fetch-all-rows";

// A fake paginated table: rows 0..total-1, optional error on one page,
// random latency so pages finish out of order.
function table(total: number, opts: { errorOnPage?: number } = {}) {
  const calls: number[] = [];
  const build = (from: number, to: number) => {
    calls.push(from);
    return new Promise<{ data: number[] | null; error: { message: string } | null }>((resolve) =>
      setTimeout(() => {
        if (opts.errorOnPage !== undefined && from === opts.errorOnPage * 1000) {
          resolve({ data: null, error: { message: "boom" } });
          return;
        }
        const rows: number[] = [];
        for (let i = from; i <= Math.min(to, total - 1); i++) rows.push(i);
        resolve({ data: rows, error: null });
      }, Math.random() * 15)
    );
  };
  return { build, calls };
}

const range = (n: number) => Array.from({ length: n }, (_, i) => i);

describe("fetchAllRows", () => {
  it("returns every row in order across pages that finish out of order", async () => {
    const t = table(10_147);
    const { data, error } = await fetchAllRows(t.build);
    expect(error).toBeNull();
    expect(data).toEqual(range(10_147));
  });

  it("handles an exact multiple of the page size", async () => {
    const t = table(3000);
    const { data, error } = await fetchAllRows(t.build);
    expect(error).toBeNull();
    expect(data).toEqual(range(3000));
  });

  it("handles an empty table and a single short page", async () => {
    expect((await fetchAllRows(table(0).build)).data).toEqual([]);
    expect((await fetchAllRows(table(5).build)).data).toEqual(range(5));
  });

  it("returns the pages before a failed page plus the error", async () => {
    const t = table(5000, { errorOnPage: 2 });
    const { data, error } = await fetchAllRows(t.build);
    expect(error).toEqual({ message: "boom" });
    expect(data).toEqual(range(2000));
  });

  it("requests each page once and only a few past the end", async () => {
    const t = table(10_147);
    await fetchAllRows(t.build);
    expect(new Set(t.calls).size).toBe(t.calls.length);
    expect(t.calls.length).toBeLessThanOrEqual(11 + 2);
  });

  it("makes a single request when everything fits in one page", async () => {
    const t = table(250);
    const { data } = await fetchAllRows(t.build);
    expect(data).toEqual(range(250));
    expect(t.calls).toEqual([0]);
  });
});
