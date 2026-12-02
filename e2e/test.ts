// The `test` every spec uses: Playwright's own, plus two settings.
// - E2E_CPU_THROTTLE=6 (opt-in) makes the browser's processor 6 times slower (Chromium's CPU throttling), which is how to see that the checks do not
//   depend on how fast the machine is.
// - Every navigation waits for the page's first resize to settle. A phone's window size is applied just after the page starts, which makes the page
//   build its court again 150 ms after the last resize (src/main.ts). A test that began in that gap (two balls on the court already) had its
//   cans and balls swept away and renumbered under it. On the dev server the page loads slower than that gap; on the live site it does not (QWW-129).

import { test as base } from "@playwright/test";

const SETTLED = "performance.now() > 400 && (!window.__lastResize || performance.now() - window.__lastResize > 300)";

export const test = base.extend<{ cpuThrottle: void; settleAfterNavigation: void }>({
  cpuThrottle: [
    async ({ page }, use) => {
      const rate = Number(process.env.E2E_CPU_THROTTLE);
      if (rate > 1 && page.context().browser()?.browserType().name() === "chromium") await (await page.context().newCDPSession(page)).send("Emulation.setCPUThrottlingRate", { rate });
      await use();
    },
    { auto: true },
  ],
  settleAfterNavigation: [
    async ({ page }, use) => {
      await page.addInitScript(() => addEventListener("resize", () => ((window as any).__lastResize = performance.now())));
      for (const name of ["goto", "reload"] as const) {
        const original = page[name].bind(page) as (...args: any[]) => Promise<unknown>;
        (page as any)[name] = async (...args: any[]) => {
          const response = await original(...args);
          await page.waitForFunction(SETTLED);
          return response;
        };
      }
      await use();
    },
    { auto: true },
  ],
});
