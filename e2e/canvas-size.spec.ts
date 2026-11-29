// QWW-130: the page sized its corner icons (and built its court) from the canvas at the moment it started. In WebKit, under load, that
// moment can come before the stylesheet has applied, when the canvas is still its unstyled 150 px tall, and no window resize follows to
// correct it: the icons stayed at their smallest. Here the canvas is made the wrong height on purpose, then right again, with no window
// resize in between: the icons must follow the canvas.

import { expect, type Page } from "@playwright/test";
import { test } from "./test";

const iconSize = (page: Page) => page.evaluate(() => document.documentElement.style.getPropertyValue("--icon-size"));

test("the icons are sized for the canvas as it is now, even when it changes with no window resize (QWW-130)", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("site:sound", "off"));
  await page.setViewportSize({ width: 750, height: 280 });
  await page.goto("./");
  await page.waitForFunction("window.__sandbox && window.__sandbox.balls().length === 2");
  expect(await iconSize(page)).toBe("28px"); // 10% of the 280 px window

  await page.evaluate(() => (document.querySelector("canvas")!.style.height = "150px")); // as before the stylesheet applies
  await expect.poll(() => iconSize(page)).toBe("20px"); // the smallest icon: the page follows the canvas
  await page.evaluate(() => (document.querySelector("canvas")!.style.height = "")); // the stylesheet's height again
  await expect.poll(() => iconSize(page)).toBe("28px");
  await expect.poll(() => page.evaluate(() => document.querySelector(".chip.toggle")!.getBoundingClientRect().width)).toBe(await page.evaluate(() => (matchMedia("(pointer: coarse)").matches ? 44 : 36))); // icon + 8 px, and 44 at least on a touch screen
});
