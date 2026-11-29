// QWW-124: the notebook's page arrow you can turn to is white and the one with nowhere to go is clearly darker, judged from what a screenshot
// shows (the pixels of each arrow's stroke on the notebook's navy surround), not from computed styles: a style check passed while a phone's
// eye saw otherwise. Runs in Chromium and in WebKit (Safari's engine). Nothing here plays a sound: the sound setting is off before the page starts.

import { expect, type Page } from "@playwright/test";
import { test } from "./test";

type Pt = [number, number];
const sandbox = <T>(page: Page, call: string) => page.evaluate(`window.__sandbox.${call}`) as Promise<T>;
const notebookDialog = (page: Page) => page.getByRole("dialog", { name: "Notebook" });

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("site:sound", "off"));
  await page.goto("./");
  await page.waitForFunction("window.__sandbox && window.__sandbox.balls().length === 2");
});

async function unzip(page: Page) {
  const from = (await sandbox<{ pull: Pt }>(page, "bag()")).pull;
  const end = await sandbox<Pt>(page, "zipPoint(1)");
  await page.mouse.move(from[0], from[1]);
  await page.mouse.down();
  await page.mouse.move(end[0], end[1], { steps: 14 });
  await page.mouse.up();
  await expect.poll(async () => (await sandbox<{ open: boolean }>(page, "bag()")).open).toBe(true);
  await page.waitForTimeout(1000);
}

async function openNotebookAt(page: Page, size: { width: number; height: number }) {
  await page.setViewportSize(size);
  await page.goto("./");
  await page.waitForFunction("window.__sandbox && window.__sandbox.balls().length === 2");
  await unzip(page);
  await page.getByRole("button", { name: "Open the notebook" }).click();
  await expect(notebookDialog(page)).toBeVisible();
  await expect.poll(async () => (await sandbox<{ fits: boolean }>(page, "notebook()")).fits, { timeout: 10_000 }).toBe(true);
  await page.mouse.move(1, 1); // off the arrows, so neither is lit by the pointer
  await expect.poll(() => notebookDialog(page).evaluate((el) => el.getAnimations({ subtree: true }).some((a) => a.playState === "running"))).toBe(false);
}

/** Screenshot the window and read the pixels of each arrow's box: the brightest one (its channels) and the navy around it (the median). */
async function pixels(page: Page) {
  const shot = (await page.screenshot()).toString("base64");
  return page.evaluate(async (b64) => {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const c = canvas.getContext("2d")!;
    c.drawImage(bitmap, 0, 0);
    const scale = bitmap.width / window.innerWidth;
    const lum = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const read = (label: RegExp) => {
      const el = [...document.querySelectorAll<HTMLButtonElement>(".v6-notebook button")].find((b) => label.test(b.getAttribute("aria-label") ?? ""))!;
      const r = el.getBoundingClientRect();
      const [x, y, w, h] = [Math.floor(r.left * scale), Math.floor(r.top * scale), Math.ceil(r.width * scale), Math.ceil(r.height * scale)];
      const data = c.getImageData(x, y, w, h).data;
      let best = [0, 0, 0];
      const all: number[] = [];
      for (let i = 0; i < data.length; i += 4) {
        const l = lum(data[i], data[i + 1], data[i + 2]);
        all.push(l);
        if (l > lum(best[0], best[1], best[2])) best = [data[i], data[i + 1], data[i + 2]];
      }
      all.sort((a, b) => a - b);
      const surround = all[all.length >> 1];
      const top = lum(best[0], best[1], best[2]);
      return { best, surround, share: (top - surround) / (255 - surround) };
    };
    return { back: read(/Turn back/), next: read(/Turn to the next page/) };
  }, shot);
}

for (const size of [
  { width: 852, height: 282 }, // an iPhone held sideways, in Safari
  { width: 750, height: 280 },
]) {
  test(`at ${size.width}x${size.height} the arrow you can turn to is white in the screenshot and the other is clearly darker (QWW-124)`, async ({ page }, info) => {
    await openNotebookAt(page, size);
    const at = `${size.width}x${size.height} in ${info.project.name}`;
    const first = await pixels(page);
    if (size.width === 852) await page.screenshot({ path: `shots/${info.project.name}-first-spread.png` });
    for (const ch of first.next.best) expect(ch, `first spread: the right arrow's brightest pixel is white in every channel (${first.next.best}) at ${at}`).toBeGreaterThanOrEqual(230);
    expect(first.back.share, `first spread: the left arrow is at most a quarter of the way from the navy to white at ${at}`).toBeLessThanOrEqual(0.25);
    await notebookDialog(page).getByRole("button", { name: /Turn to the next page/ }).click();
    await expect.poll(async () => (await sandbox<{ spread: number }>(page, "notebook()")).spread).toBe(1);
    const settled = () => expect.poll(() => notebookDialog(page).evaluate((el) => el.getAnimations({ subtree: true }).some((a) => a.playState === "running"))).toBe(false);
    // The pointer is still on the arrow just tapped, which is now the disabled one. On a phone that is how it stays (Safari's sticky hover), and
    // `.chip:hover` must not light it.
    await settled();
    const tapped = await pixels(page);
    if (size.width === 852) await page.screenshot({ path: `shots/${info.project.name}-last-spread.png` });
    for (const [what, last] of [["the pointer still on the arrow just tapped", tapped]] as const) {
      for (const ch of last.back.best) expect(ch, `last spread, ${what}: the left arrow's brightest pixel is white in every channel (${last.back.best}) at ${at}`).toBeGreaterThanOrEqual(230);
      expect(last.next.share, `last spread, ${what}: the right arrow is at most a quarter of the way from the navy to white at ${at}`).toBeLessThanOrEqual(0.25);
    }
    // and with the pointer moved away
    await page.mouse.move(1, 1);
    await settled();
    const away = await pixels(page);
    for (const ch of away.back.best) expect(ch, `last spread, pointer away: the left arrow's brightest pixel is white in every channel (${away.back.best}) at ${at}`).toBeGreaterThanOrEqual(230);
    expect(away.next.share, `last spread, pointer away: the right arrow is at most a quarter of the way from the navy to white at ${at}`).toBeLessThanOrEqual(0.25);
  });
}

test("at 1280x800 the words fit one spread, so no page arrow shows (QWW-124)", async ({ page }) => {
  await openNotebookAt(page, { width: 1280, height: 800 });
  await expect(notebookDialog(page).getByRole("button", { name: /Turn/ }).filter({ visible: true })).toHaveCount(0);
});
