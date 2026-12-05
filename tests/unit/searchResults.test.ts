import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { PdfEngine } from "../../src/core/engine";
import { RESULT_HEADER_H, RESULT_ITEM_H, hitAt, resultLayout } from "../../src/ui/doc/SearchResults";
import type { SearchHit } from "../../src/core/types";

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`../fixtures/${name}`, import.meta.url)));
const hit = (page: number, start = 0): SearchHit => ({ page, start, end: start + 1, rects: [] });

describe("search results list layout", () => {
  it("places each row after its page heading, and finds the row at a height", () => {
    const hits = [hit(0), hit(0, 5), hit(2), hit(7), hit(7, 3)];
    const { headers, height } = resultLayout(hits);
    expect([...headers]).toEqual([1, 1, 2, 3, 3]);
    expect(height).toBe(5 * RESULT_ITEM_H + 3 * RESULT_HEADER_H);
    // Row 2 (page 3) starts after two headings and two rows.
    const top2 = 2 * RESULT_ITEM_H + 2 * RESULT_HEADER_H;
    expect(hitAt(headers, 0)).toBe(0);
    expect(hitAt(headers, top2 - 1)).toBe(2);
    expect(hitAt(headers, top2 + RESULT_ITEM_H)).toBe(3);
    expect(hitAt(headers, height + 1000)).toBe(5);
  });

  it("lays out a million hits quickly", () => {
    const hits = Array.from({ length: 1_000_000 }, (_, i) => hit(i >> 6, i & 63));
    const t = performance.now();
    const { headers } = resultLayout(hits);
    expect(hitAt(headers, 1e9)).toBe(1_000_000);
    expect(performance.now() - t).toBeLessThan(200);
  });
});

describe("hits without snippets", () => {
  it("finds well over 5,000 hits, and fetches the same snippets later", () => {
    const engine = new PdfEngine();
    const r = engine.open(fixture("long-600.pdf"));
    if (r.status !== "ok") throw new Error("expected ok");
    const id = r.info.docId;
    const opts = { caseSensitive: false, wholeWord: false, regex: true };
    const all: SearchHit[] = [];
    for (let p = 0; p < 600; ) {
      const { hits, next } = engine.find(id, "[a-z]", opts, p, 600, 1_000_000, 10_000, true, false);
      for (const h of hits) all.push(h);
      p = next;
    }
    expect(all.length).toBeGreaterThan(5000);
    expect(all[0].match).toBeUndefined();
    // Every hit shares one empty rectangle list instead of carrying its own.
    expect(new Set(all.map((h) => h.rects)).size).toBe(1);
    const sample = [all[0], all[2500], all[all.length - 1]];
    const withText = sample.map((h) => engine.find(id, "[a-z]", opts, h.page, h.page + 1).hits.find((x) => x.start === h.start)!);
    const snippets = engine.hitSnippets(id, sample);
    snippets.forEach((s, i) => expect(s).toEqual({ before: withText[i].before, match: withText[i].match, after: withText[i].after }));
  });
});

describe("search batches", () => {
  it("never drops hits on the page where a batch fills up", () => {
    const engine = new PdfEngine();
    const r = engine.open(fixture("long-300.pdf"));
    if (r.status !== "ok") throw new Error("expected ok");
    const opts = { caseSensitive: false, wholeWord: false, regex: true };
    const whole = engine.find(r.info.docId, "[a-z]", opts, 0, 300, Infinity, 1e6, true, false).hits;
    // Tiny batches, each ending mid-page: together they must find exactly the same hits.
    const batched = [];
    for (let p = 0; p < 300; ) {
      const { hits, next } = engine.find(r.info.docId, "[a-z]", opts, p, 300, 7, 1e6, true, false);
      batched.push(...hits);
      expect(next).toBeGreaterThan(p);
      p = next;
    }
    expect(batched.map((h) => `${h.page}:${h.start}`)).toEqual(whole.map((h) => `${h.page}:${h.start}`));
  });
});

describe("snippets for stale hits", () => {
  it("gives null for hits on pages deleted since the search, without failing the others", () => {
    const engine = new PdfEngine();
    const r = engine.open(fixture("long-300.pdf"));
    if (r.status !== "ok") throw new Error("expected ok");
    const id = r.info.docId;
    const { hits } = engine.find(id, "Long", { caseSensitive: false, wholeWord: false, regex: false }, 297, 300, 100, 1e6, true, false);
    expect(hits.map((h) => h.page)).toEqual([297, 298, 299]);
    engine.deletePages(id, [298, 299]);
    const s = engine.hitSnippets(id, hits);
    expect(s[0]?.match).toBe("Long");
    expect(s.slice(1)).toEqual([null, null]);
  });
});

describe("searching a range that runs past the last page", () => {
  it("reports the range as finished, so a search started before pages were deleted ends", () => {
    const engine = new PdfEngine();
    const r = engine.open(fixture("long-300.pdf"));
    if (r.status !== "ok") throw new Error("expected ok");
    const id = r.info.docId;
    engine.deletePages(id, [298, 299]);
    const opts = { caseSensitive: false, wholeWord: false, regex: false };
    // Asked for pages 290 to 300 of what is now a 298-page document.
    const { hits, next } = engine.find(id, "Long", opts, 290, 300, 100, 1e6, true, false);
    expect(hits.map((h) => h.page)).toEqual([290, 291, 292, 293, 294, 295, 296, 297]);
    expect(next).toBe(300);
    // A range that ends before the last page still continues where it stopped.
    expect(engine.find(id, "Long", opts, 0, 300, 3, 1e6, true, false).next).toBe(3);
  });
});
