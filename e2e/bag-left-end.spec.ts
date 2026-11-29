// A ball resting against the bag's left end goes behind it, as a ball beside the bench's left end does (QWW-114, item 10 of Quinn-Wai's
// review of PR #22). The balls land on the bag's outline half way back, so a ball at rest against its left end overlaps the drawn front
// panel's bulging end (by about a third to three quarters of its disc, depending on the window), yet the whole bag is drawn under the
// canvas and the ball shows in front of it. Wanted: the bag's front-left is drawn over the part of the ball behind it, shut and open.
//
// What is in view is measured on the screen itself, not from any layer's markup: the ball's disc is shot once as the page draws it and
// once with the canvas hidden, and the pixels that differ are the part of the ball the eye sees. So the check holds however the bag is
// drawn over the ball. Every project runs it (the phones held sideways too, with a mouse), at 1280 x 800, at the iPhone's 750 x 280 and
// at the 852 x 282 Quinn-Wai's iPhone showed on the preview.

import { expect, type Page } from "@playwright/test";
import { test } from "./test";
import { drawn, freeze, run } from "./frozen";

type Pt = [number, number];

interface Ball {
  id: number;
  held: boolean;
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
}

interface Layout {
  k: number;
  benchSurfaceY: number;
  bagAt: Pt;
}

const sandbox = <T>(page: Page, call: string) => page.evaluate(`window.__sandbox.${call}`) as Promise<T>;
const balls = (page: Page) => sandbox<Ball[]>(page, "balls()");
const ball = async (page: Page, id: number) => (await balls(page)).find((b) => b.id === id)!;

const WINDOWS = [
  { width: 1280, height: 800 },
  { width: 750, height: 280 },
  { width: 852, height: 282 },
];

/** The convex hull of some points (monotone chain). */
function hullOf(points: Pt[]): Pt[] {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o: Pt, a: Pt, b: Pt) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (pts: Pt[]) => {
    const h: Pt[] = [];
    for (const q of pts) {
      while (h.length >= 2 && cross(h[h.length - 2], h[h.length - 1], q) <= 0) h.pop();
      h.push(q);
    }
    h.pop();
    return h;
  };
  return [...half(p), ...half(p.reverse())];
}

const errors = new WeakMap<Page, string[]>();
test.beforeEach(async ({ page }) => {
  const seen: string[] = [];
  errors.set(page, seen);
  page.on("pageerror", (e) => seen.push(String(e)));
});
test.afterEach(async ({ page }) => {
  expect(errors.get(page), "the page raised no errors").toEqual([]);
});

/** Open the page at `size`, unzipped if `open`, then stop its clock. */
async function bagPage(page: Page, size: { width: number; height: number }, open: boolean) {
  await page.setViewportSize(size);
  await page.goto("./");
  await page.waitForFunction("window.__sandbox && window.__sandbox.balls().length === 2");
  if (open) {
    const from = (await sandbox<{ pull: Pt }>(page, "bag()")).pull;
    const end = await sandbox<Pt>(page, "zipPoint(1)");
    await page.mouse.move(from[0], from[1]);
    await page.mouse.down();
    await page.mouse.move(end[0], end[1], { steps: 14 });
    await page.mouse.up();
    await expect.poll(async () => (await sandbox<{ open: boolean }>(page, "bag()")).open).toBe(true);
    await page.waitForTimeout(1000); // what is in the bag comes up
  }
  await freeze(page);
  const L = await sandbox<Layout>(page, "scene()");
  const r = (await balls(page))[0].r;
  // the drawn front panel's left end (its bulge), page px, from the page's own art
  const art = await sandbox<{ face: Pt[]; anchor: Pt }>(page, "bagArt()");
  const face = art.face.map((p) => [L.bagAt[0] + (p[0] - art.anchor[0]) * L.k, L.bagAt[1] + p[1] * L.k] as Pt);
  return { L, r, faceLeft: Math.min(...face.map((p) => p[0])), faceRight: Math.max(...face.map((p) => p[0])), faceTop: Math.min(...face.map((p) => p[1])) };
}

/**
 * Put a ball at rest on the seat against the bag's left end: the furthest right on the seat a ball let go there stays put (the court
 * pushes one let go any further right out of the bag). Found by trying, so it follows the bag's outline wherever it is.
 */
async function ballAgainstEnd(page: Page, L: Layout, r: number, faceLeft: number) {
  const y = L.benchSurfaceY - r - 0.5;
  let rest = NaN;
  for (let x = faceLeft - 3 * r; x < faceLeft + 3 * r; x += r / 10) {
    const id = await sandbox<number>(page, `drop(${x}, ${y})`);
    await run(page, 0.5);
    const b = await ball(page, id);
    await sandbox(page, `remove(${id})`);
    if (Math.abs(b.x - x) > 1 || b.y < y - 1) break;
    rest = x;
  }
  expect(Number.isFinite(rest), "a ball let go on the seat left of the bag stays there").toBe(true);
  const id = await sandbox<number>(page, `drop(${rest}, ${y})`);
  await run(page, 2);
  const b = await ball(page, id);
  expect(Math.hypot(b.vx, b.vy), "it is at rest").toBeLessThan(2);
  return b;
}

/**
 * The share of a ball's disc that is in view: shot as drawn and with the canvas hidden, the pixels that differ. The racquet's layer
 * (`.v6-front`, over everything) is hidden for both shots, so that only what the bag hides counts: its handle stands near the bag's end.
 */
async function inView(page: Page, b: Ball) {
  return (await inViewDetail(page, b, [])).share;
}

/** As `inView`, and also how many points of the ball's disc lie inside `silhouette` (page px, 1.5 px clear of its edge) yet show the ball. */
async function inViewDetail(page: Page, b: Ball, silhouette: Pt[]) {
  await page.evaluate(() => ((document.querySelector(".v6-front") as HTMLElement).style.visibility = "hidden"));
  const clip = { x: Math.floor(b.x - b.r - 2), y: Math.floor(b.y - b.r - 2), width: Math.ceil(2 * b.r + 4), height: Math.ceil(2 * b.r + 4) };
  await drawn(page);
  const shown = (await page.screenshot({ clip, scale: "css" })).toString("base64");
  await page.evaluate(() => (document.querySelector("canvas")!.style.visibility = "hidden"));
  await drawn(page);
  const without = (await page.screenshot({ clip, scale: "css" })).toString("base64");
  await page.evaluate(() => (document.querySelector("canvas")!.style.visibility = ""));
  await page.evaluate(() => ((document.querySelector(".v6-front") as HTMLElement).style.visibility = ""));
  await drawn(page);
  return page.evaluate(
    async ({ shown, without, b, clip, silhouette }) => {
      // inside the convex `silhouette`, by at least 1.5 px
      const inside = (x: number, y: number) => {
        if (silhouette.length < 3) return false;
        let sign = 0;
        for (let i = 0; i < silhouette.length; i++) {
          const [ax, ay] = silhouette[i];
          const [bx, by] = silhouette[(i + 1) % silhouette.length];
          const cross = ((bx - ax) * (y - ay) - (by - ay) * (x - ax)) / (Math.hypot(bx - ax, by - ay) || 1);
          if (Math.abs(cross) < 1.5) return false;
          if (sign === 0) sign = Math.sign(cross);
          else if (Math.sign(cross) !== sign) return false;
        }
        return true;
      };
      const pixels = async (png: string) => {
        const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob());
        const c = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d")!;
        c.drawImage(bitmap, 0, 0);
        return c.getImageData(0, 0, bitmap.width, bitmap.height);
      };
      const A = await pixels(shown);
      const B = await pixels(without);
      let all = 0;
      let seen = 0;
      let leaks = 0;
      for (let y = 0; y < A.height; y++)
        for (let x = 0; x < A.width; x++) {
          const dx = clip.x + x + 0.5 - b.x;
          const dy = clip.y + y + 0.5 - b.y;
          if (dx * dx + dy * dy > (b.r - 1) ** 2) continue; // inside the disc, clear of its anti-aliased edge
          all++;
          const i = 4 * (y * A.width + x);
          if (Math.abs(A.data[i] - B.data[i]) + Math.abs(A.data[i + 1] - B.data[i + 1]) + Math.abs(A.data[i + 2] - B.data[i + 2]) > 40) {
            seen++;
            if (inside(clip.x + x + 0.5, clip.y + y + 0.5)) leaks++;
          }
        }
      return { share: seen / all, leaks };
    },
    { shown, without, b, clip, silhouette },
  );
}

test.describe("the bag's left end", () => {
  for (const open of [false, true]) {
    test(`a ball resting against it, with the bag ${open ? "open" : "shut"}, shows only its back part, and a press on that part takes it`, async ({ page }) => {
      test.setTimeout(180_000);
      for (const size of WINDOWS) {
        const at = `${size.width}x${size.height}`;
        const { L, r, faceLeft } = await bagPage(page, size, open);
        const b = await ballAgainstEnd(page, L, r, faceLeft);
        expect(b.x, `it rests against the bag's drawn end, overlapping it, at ${at}`).toBeGreaterThan(faceLeft - r);
        const share = await inView(page, b);
        // Today the whole ball is in view (0.94 to 1). Behind the bag's front-left, only its back part shows: still enough to see and take.
        expect(share, `only the ball's back part is in view at ${at}`).toBeLessThan(0.8);
        expect(share, `enough of it is in view to see at ${at}`).toBeGreaterThan(0.15);

        // the part in view is its left, the side away from the bag; a press there takes it. (Low on that side: on a phone the zip pull's
        // fingertip-sized button reaches down over the top of a ball here while the bag is shut, and takes a press there first.)
        const grip: Pt = [b.x - b.r * 0.5, b.y + b.r * 0.5];
        await page.mouse.move(grip[0], grip[1]);
        await page.mouse.down();
        for (let i = 1; i <= 4; i++) {
          await page.mouse.move(grip[0] - 8 * i, grip[1] - 10 * i);
          await run(page, 1 / 60);
        }
        expect((await ball(page, b.id)).held, `a press on the ball's visible part takes it at ${at}`).toBe(true);
        await page.mouse.up();
      }
    });
  }

  test("no part of a ball against the end that lies inside the bag's drawn outline shows (QWW-122)", async ({ page }) => {
    test.setTimeout(180_000);
    for (const open of [false, true]) {
      for (const size of WINDOWS) {
        const at = `${size.width}x${size.height}, the bag ${open ? "open" : "shut"}`;
        const { L, r, faceLeft } = await bagPage(page, size, open);
        const b = await ballAgainstEnd(page, L, r, faceLeft);
        // the bag as drawn: its front panel and the depth it is carried back by, as one convex outline, page px
        const silhouette = await page.evaluate(async (L: Layout) => {
          const art = await import(/* @vite-ignore */ "/src/v6/art.ts");
          const F = art.sampleF() as Pt[];
          const all = [...F, ...F.map((p) => [p[0] + art.BAG_D[0], p[1] + art.BAG_D[1]] as Pt)];
          return (art.hull(all) as Pt[]).map((p) => [L.bagAt[0] + (p[0] - art.BAG_ANCHOR[0]) * L.k, L.bagAt[1] + p[1] * L.k] as Pt);
        }, L);
        const { leaks } = await inViewDetail(page, b, silhouette);
        expect(leaks, `no point of the ball's disc inside the bag's drawn outline shows its colour at ${at}`).toBe(0);
      }
    }
  });

  // QWW-133 (the third pass on this): a ball anywhere along the bag's left side, not only one on the seat, goes behind the bag.
  // The positions are read from the page's own art, so the test also runs on the live site.
  for (const open of [false, true]) {
    for (const size of [...WINDOWS, { width: 1728, height: 900 }]) {
      test(`no part of a ball along the bag's whole left side that lies inside the bag's drawn outline shows, ${size.width}x${size.height}, the bag ${open ? "open" : "shut"} (QWW-133)`, async ({ page }, testInfo) => {
        // The phone projects run only the pixel-heavy checks above: at 3x pixel density this sweep (14 balls, 2 screenshots each) outlasts any
        // sane timeout, and the sizes it adds to the phones' own are the same drawing.
        test.skip(testInfo.project.name !== "chromium", "the sweep runs in the desktop project");
        test.setTimeout(120_000);
        const at = `${size.width}x${size.height}, the bag ${open ? "open" : "shut"}`;
        const { L, r } = await bagPage(page, size, open);
        const art = await sandbox<{ face: Pt[]; anchor: Pt; depth: Pt }>(page, "bagArt()");
        const toPage = (p: Pt, back: number): Pt => [L.bagAt[0] + (p[0] + art.depth[0] * back - art.anchor[0]) * L.k, L.bagAt[1] + (p[1] + art.depth[1] * back) * L.k];
        const silhouette = hullOf([...art.face.map((p) => toPage(p, 0)), ...art.face.map((p) => toPage(p, 1))]);
        const outline = hullOf(art.face.map((p) => toPage(p, 0.5)));
        const area = outline.reduce((s, [x, y], i) => s + x * outline[(i + 1) % outline.length][1] - outline[(i + 1) % outline.length][0] * y, 0);
        // points on the outline's left side (its outward normal leaning left by 30 degrees or more), evenly by arc length, and a ball's centre
        // for each, touching the outline from outside, kept above the seat
        const edges: { a: Pt; len: number; n: Pt }[] = [];
        for (let i = 0; i < outline.length; i++) {
          const a = outline[i];
          const b = outline[(i + 1) % outline.length];
          const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
          const n: Pt = area > 0 ? [(b[1] - a[1]) / len, -(b[0] - a[0]) / len] : [-(b[1] - a[1]) / len, (b[0] - a[0]) / len];
          if (len > 0 && n[0] <= -0.5) edges.push({ a, len, n });
        }
        const total = edges.reduce((s, e) => s + e.len, 0);
        const centres: Pt[] = [];
        for (let i = 0; i < 80; i++) {
          let at = ((i + 0.5) / 80) * total;
          for (const e of edges) {
            if (at > e.len) {
              at -= e.len;
              continue;
            }
            const b = outline[(outline.indexOf(e.a) + 1) % outline.length];
            const t = at / e.len;
            centres.push([e.a[0] + (b[0] - e.a[0]) * t + e.n[0] * r, e.a[1] + (b[1] - e.a[1]) * t + e.n[1] * r]);
            break;
          }
        }
        const above = centres.filter((c) => c[1] <= L.benchSurfaceY - r + 0.5);
        const usable = above.filter((_, i) => i % Math.ceil(above.length / 14) === 0);
        expect(usable.length, `at least 12 positions along the bag's left side at ${at}`).toBeGreaterThanOrEqual(12);
        const seat = await ballAgainstEnd(page, L, r, Math.min(...silhouette.map((p) => p[0])));
        await sandbox(page, `remove(${seat.id})`);
        for (const c of [[seat.x, seat.y] as Pt, ...usable]) {
          const id = await sandbox<number>(page, `drop(${c[0]}, ${c[1]})`);
          const b = await ball(page, id);
          const { leaks } = await inViewDetail(page, { ...b, x: c[0], y: c[1] }, silhouette);
          expect(leaks, `no point of the ball at (${c[0].toFixed(0)}, ${c[1].toFixed(0)}) inside the bag's drawn outline shows at ${at}`).toBe(0);
          await sandbox(page, `remove(${id})`);
        }
      });
    }
  }

  test("a ball just left of the end, or on top of the bag, is wholly in view", async ({ page }) => {
    test.setTimeout(180_000);
    for (const size of WINDOWS) {
      for (const open of [false, true]) {
        const at = `${size.width}x${size.height}, the bag ${open ? "open" : "shut"}`;
        const { L, r, faceLeft, faceRight, faceTop } = await bagPage(page, size, open);
        // on the seat, a ball's width clear of the bag's drawn end
        const clear = await sandbox<number>(page, `drop(${faceLeft - 2.2 * r}, ${L.benchSurfaceY - r - 0.5})`);
        await run(page, 1);
        expect(await inView(page, await ball(page, clear)), `a ball on the seat clear of the bag is wholly in view at ${at}`).toBeGreaterThan(0.95);
        await sandbox(page, `remove(${clear})`);
        // up on the bag, toward its left end: on its top when shut, on its top or a can's lid when open
        const x = faceLeft + 0.35 * (faceRight - faceLeft);
        const onTop = await sandbox<number>(page, `drop(${x}, ${faceTop - 3 * r})`);
        await run(page, 1);
        const t = await ball(page, onTop);
        expect(t.y, `it rests up on the bag, not on the seat, at ${at}`).toBeLessThan(L.benchSurfaceY - 2 * r);
        expect(await inView(page, t), `a ball resting up on the bag is wholly in view at ${at}`).toBeGreaterThan(0.95);
        await sandbox(page, `remove(${onTop})`);
      }
    }
  });
});
