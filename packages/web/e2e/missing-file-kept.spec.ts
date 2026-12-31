/**
 * A 404 the browser itself keeps. Everything under /_next/static/ is served as
 * "immutable", so a kept 404 would come back at every reload and the page would
 * stay broken (src/lib/missing-files.ts). The browser's own cache is the thing
 * under test: page.route would switch it off, so a small server stands before
 * the site instead and answers for one file.
 */
import { request as ask, createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, type Page, test } from "@playwright/test";

const FILE = "/_next/static/chunks/0000-kept.js";
const KEEP = "public, max-age=31536000, immutable";

interface Site {
  url: string;
  /** Looks left that still find nothing; Infinity: all of them. */
  missing: number;
  /** A look found the file: from then on it is there for everybody. */
  found: boolean;
  /** The page asks for the file, as one of its own scripts. */
  wanted: boolean;
  /** The page's own second looks. What a browser asks for by itself is not counted:
      WebKit sometimes asks for a script twice. */
  looks: number;
  /** How many there had been when the page was opened the last time. */
  looksBefore: number;
  stop: () => Promise<void>;
}

async function serve(target: string): Promise<Site> {
  const site = { missing: 0, found: false, wanted: false, looks: 0, looksBefore: 0 } as Site;
  const server: Server = createServer((req, res) => {
    if (req.url === FILE) {
      // Past the browser's cache: only the second look asks like that.
      const look = req.headers["cache-control"]?.includes("no-cache") === true;
      if (look) {
        site.looks += 1;
        if (site.missing > 0) site.missing -= 1;
        else site.found = true;
      }
      const gone = !site.found;
      res.writeHead(gone ? 404 : 200, {
        "Content-Type": gone ? "text/html" : "text/javascript",
        "Cache-Control": KEEP,
        "X-Content-Type-Options": "nosniff",
      });
      res.end(gone ? "<p>Not found</p>" : "window.keptFile = true;");
      return;
    }
    const to = new URL(req.url ?? "/", target);
    const headers = { ...req.headers, host: to.host, "accept-encoding": "identity" };
    // "Not changed" would bring back the page of the first visit, without the file.
    if (site.wanted) delete headers["if-none-match"];
    const upstream = ask(to, { method: req.method, headers }, (from) => {
      const page = from.headers["content-type"]?.startsWith("text/html") && site.wanted;
      if (!page) {
        res.writeHead(from.statusCode ?? 502, from.headers);
        from.pipe(res);
        return;
      }
      site.looksBefore = site.looks;
      const parts: Buffer[] = [];
      from.on("data", (part: Buffer) => parts.push(part));
      from.on("end", () => {
        const { "content-length": _, "transfer-encoding": __, ...rest } = from.headers;
        res.writeHead(from.statusCode ?? 502, rest);
        const html = Buffer.concat(parts).toString("utf8");
        res.end(html.replace("</head>", `<script src="${FILE}" async></script></head>`));
      });
    });
    upstream.on("error", () => res.writeHead(502).end());
    req.pipe(upstream);
  });
  await new Promise<void>((resolve) => server.listen(0, "localhost", resolve));
  site.url = `http://localhost:${(server.address() as AddressInfo).port}`;
  site.stop = () =>
    new Promise((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    });
  return site;
}

const loads = (page: Page) =>
  page.evaluate(() => Number(sessionStorage.getItem("test.loads"))).catch(() => 0);
const whole = (page: Page) =>
  page
    .evaluate(
      () =>
        (window as { keptFile?: boolean }).keptFile === true && window.klornPageGuard !== undefined,
    )
    .catch(() => false);
const line = (page: Page) => page.locator("#klorn-missing-files");

for (const worker of ["block", "allow"] as const) {
  test.describe(`a 404 the browser keeps, service worker: ${worker}`, () => {
    test.use({ serviceWorkers: worker });
    let site: Site;

    test.beforeEach(async ({ page, baseURL }) => {
      site = await serve(baseURL ?? "");
      await page.addInitScript(() => {
        const count = Number(sessionStorage.getItem("test.loads")) + 1;
        sessionStorage.setItem("test.loads", `${count}`);
        localStorage.setItem("klorn-profile", JSON.stringify({ language: "ko" }));
      });
      if (worker === "allow") {
        // The first visit brings the worker; from then on it answers for the page.
        await page.goto(`${site.url}/login`);
        await expect
          .poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null))
          .toBe(true);
        await page.evaluate(() => sessionStorage.clear());
      }
      site.wanted = true;
    });
    test.afterEach(() => site.stop());

    test("one reload, and the page is whole", async ({ page }) => {
      await page.goto(`${site.url}/login`);
      await expect.poll(() => whole(page), { timeout: 15_000 }).toBe(true);
      expect(await loads(page)).toBe(2);
      expect(site.looksBefore).toBe(1);
      // It stays whole, and there is no second reload.
      await page.waitForTimeout(3_000);
      expect(await whole(page)).toBe(true);
      expect(await loads(page)).toBe(2);
      await expect(line(page)).toHaveCount(0);
    });

    test("missing for longer than one look: it looks again before it reloads", async ({ page }) => {
      site.missing = 1;
      await page.goto(`${site.url}/login`);
      await expect.poll(() => whole(page), { timeout: 20_000 }).toBe(true);
      expect(await loads(page)).toBe(2);
      expect(site.looksBefore).toBe(2);
    });

    test("still missing: the line, no reload, and the button heals it later", async ({ page }) => {
      site.missing = Number.POSITIVE_INFINITY;
      await page.goto(`${site.url}/login`);
      await expect(line(page)).toBeVisible({ timeout: 20_000 });
      await page.waitForTimeout(4_000);
      expect(await loads(page)).toBe(1);
      expect(site.looks).toBe(2);

      site.missing = 0;
      await line(page).getByRole("button", { name: "다시 불러오기" }).click();
      await expect.poll(() => whole(page), { timeout: 15_000 }).toBe(true);
      expect(await loads(page)).toBe(2);
      await expect(line(page)).toHaveCount(0);
    });
  });
}
