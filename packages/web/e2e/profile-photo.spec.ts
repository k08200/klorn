import { expect, type Page, test } from "@playwright/test";
import en from "../src/lib/locales/en";
import ko from "../src/lib/locales/ko";
import zh from "../src/lib/locales/zh";
import { lowestContrast } from "./support/contrast";

/**
 * Settings › Profile & sign-in, "Profile photo", and the owner's limit in
 * Settings › Team (PROFILE_PHOTOS_ENABLED). The mock API keeps state, so what
 * shows is what the server saved. Made-up people only.
 *
 * Run (the API is mocked; nothing else needs to be up):
 *   pnpm exec playwright test e2e/profile-photo.spec.ts
 */

const LOCALES = { en, ko, zh } as const;
type Locale = keyof typeof LOCALES;
type Sharing = "NONE" | "COMPANY" | "KLORN";
const WIDTH: Sharing[] = ["NONE", "COMPANY", "KLORN"];

const USER = {
  id: "user-1",
  email: "dana@hanbit.example",
  name: "Dana Park",
  plan: "PRO",
  role: "USER",
  entitled: true,
  googleConnected: true,
  hasAnyMailSource: true,
  unifiedHome: true,
  mailV2: true,
  shellV3: true,
  peopleHome: true,
  teams: true,
  profilePhotos: true,
};

interface Server {
  image: string | null;
  sharing: Sharing;
  company: { name: string; limit: Sharing } | null;
  uploads: { type: string; bytes: Buffer }[];
  /** Answers the next change with this instead of applying it. */
  refuse: { status: number; json: unknown } | null;
  limits: unknown[];
}

const org = (server: Server) => ({
  org: {
    id: "org-1",
    name: server.company?.name,
    slug: "hanbit",
    companyDomains: [],
    autoReplyDisabled: false,
    agentModeCap: null,
    photoSharing: server.company?.limit,
    seats: {
      purchased: 0,
      used: 1,
      status: null,
      interval: null,
      active: true,
      checkoutIntervals: [],
      cancelAt: null,
    },
  },
  me: { membershipId: "m-1", role: "OWNER", seated: false, sharesFreeBusy: false },
});

const view = (server: Server) => ({
  hasPhoto: server.image !== null,
  image: server.image,
  sharing: {
    current: server.sharing,
    options: server.company ? WIDTH.slice(0, WIDTH.indexOf(server.company.limit) + 1) : [],
    company: server.company,
  },
  addresses: [USER.email, "dana.park@home.example"],
});

async function open(
  page: Page,
  options: {
    path?: string;
    locale?: Locale;
    user?: Record<string, unknown>;
    server?: Partial<Server>;
  } = {},
): Promise<Server> {
  const server: Server = {
    image: null,
    sharing: "COMPANY",
    company: { name: "Hanbit Foods", limit: "KLORN" },
    uploads: [],
    refuse: null,
    limits: [],
    ...options.server,
  };
  await page.addInitScript((language) => {
    localStorage.setItem("klorn-token", "test-token");
    localStorage.setItem("klorn-profile", JSON.stringify({ language }));
  }, options.locale ?? "en");
  await page.route(/\/api\//, async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const method = request.method();
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body });
    if (pathname === "/api/auth/me") return json({ user: { ...USER, ...options.user } });
    if (pathname.startsWith("/api/profile-photo")) {
      if (method !== "GET" && server.refuse) {
        const { status, json: body } = server.refuse;
        server.refuse = null;
        return json(body, status);
      }
      if (method === "PUT") {
        const bytes = request.postDataBuffer() ?? Buffer.alloc(0);
        const type = request.headers()["content-type"] ?? "";
        server.uploads.push({ type, bytes });
        server.image = `data:${type};base64,${bytes.toString("base64")}`;
      }
      if (method === "DELETE") server.image = null;
      if (method === "PATCH") server.sharing = request.postDataJSON().sharing;
      return json(view(server));
    }
    if (pathname === "/api/orgs/current") {
      if (method === "PATCH") {
        const change = request.postDataJSON();
        server.limits.push(change);
        if (server.company) server.company.limit = change.photoSharing;
      }
      return json(server.company ? org(server) : { org: null });
    }
    if (pathname === "/api/orgs/current/members") return json({ members: [] });
    if (pathname === "/api/orgs/current/invites") return json({ invites: [] });
    return json({ error: "not mocked" }, 404);
  });
  await page.goto(options.path ?? "/settings/profile");
  return server;
}

/** A made-up portrait: a wide picture with a face left of the middle. */
async function portrait(page: Page, width = 1600, height = 1000): Promise<Buffer> {
  const url = await page.evaluate(
    ([w, h]) => {
      const canvas = document.createElement("canvas");
      canvas.width = w ?? 0;
      canvas.height = h ?? 0;
      const c = canvas.getContext("2d");
      if (!c) throw new Error("no canvas");
      const scale = canvas.height / 1000;
      c.scale(scale, scale);
      const sky = c.createLinearGradient(0, 0, 1600, 1000);
      sky.addColorStop(0, "#7db8a8");
      sky.addColorStop(1, "#e8c27a");
      c.fillStyle = sky;
      c.fillRect(0, 0, 1600, 1000);
      const oval = (fill: string, x: number, y: number, rx: number, ry: number) => {
        c.fillStyle = fill;
        c.beginPath();
        c.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
        c.fill();
      };
      oval("#2d4a63", 700, 1050, 380, 300);
      oval("#3a2a22", 700, 440, 235, 275);
      oval("#e3b08f", 700, 500, 190, 235);
      oval("#2b2220", 630, 480, 18, 22);
      oval("#2b2220", 770, 480, 18, 22);
      c.strokeStyle = "#8c3b34";
      c.lineWidth = 14;
      c.beginPath();
      c.arc(700, 570, 75, 0.25, Math.PI - 0.25);
      c.stroke();
      return canvas.toDataURL("image/png");
    },
    [width, height],
  );
  return Buffer.from(url.split(",")[1] ?? "", "base64");
}

async function pick(page: Page, buffer: Buffer, mimeType = "image/png") {
  await page.getByTestId("photo-file").setInputFiles({ name: "me.png", mimeType, buffer });
}

const panel = (page: Page) => page.getByTestId("profile-photo");

test("a picked photo is cut to a small square in the browser, saved, changed and removed", async ({
  page,
}) => {
  const server = await open(page);
  await expect(panel(page)).toContainText("You have no photo");
  const original = await portrait(page);
  await pick(page, original);
  await expect(page.getByRole("heading", { name: "Position your photo" })).toBeFocused();
  expect(server.uploads).toHaveLength(0);
  await page.getByRole("button", { name: "Save photo" }).click();
  const own = page.getByAltText("Your profile photo");
  await expect(own).toBeVisible();
  await expect(panel(page).getByRole("status")).toHaveText("Photo saved.");
  const sent = server.uploads[0];
  expect(sent?.type).toBe("image/webp");
  expect(sent?.bytes.length).toBeLessThanOrEqual(64 * 1024);
  expect(sent?.bytes.subarray(8, 12).toString()).toBe("WEBP");
  expect(
    await own.evaluate((img: HTMLImageElement) => [img.naturalWidth, img.naturalHeight]),
  ).toEqual([256, 256]);
  await page.getByRole("button", { name: "Remove photo" }).click();
  await expect(own).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Choose photo" })).toBeVisible();
});

test("the square moves with the sliders by keyboard and by dragging", async ({ page }) => {
  const server = await open(page);
  await pick(page, await portrait(page));
  const across = page.getByRole("slider", { name: "Left to right" });
  await across.focus();
  await page.keyboard.press("Home");
  await expect(across).toHaveValue("0");
  await page.getByRole("button", { name: "Save photo" }).click();
  await expect(page.getByAltText("Your profile photo")).toBeVisible();
  await pick(page, await portrait(page));
  const canvas = page.getByTestId("photo-crop").locator("canvas");
  const box = await canvas.boundingBox();
  if (!box) throw new Error("no preview");
  await page.mouse.move(box.x + 100, box.y + 100);
  await page.mouse.down();
  await page.mouse.move(box.x + 20, box.y + 100, { steps: 4 });
  await page.mouse.up();
  expect(Number(await across.inputValue())).toBeGreaterThan(0.6);
  await page.getByRole("button", { name: "Save photo" }).click();
  await expect.poll(() => server.uploads.length).toBe(2);
  expect(server.uploads[0]?.bytes.equals(server.uploads[1]?.bytes ?? Buffer.alloc(0))).toBe(false);
});

test("a file that is no picture and a refused save change nothing and say so", async ({ page }) => {
  const server = await open(page);
  await pick(page, Buffer.from("not a picture"));
  await expect(panel(page).getByRole("alert")).toContainText("This picture cannot be used");
  await pick(page, await portrait(page));
  server.refuse = { status: 500, json: { error: "x" } };
  await page.getByRole("button", { name: "Save photo" }).click();
  await expect(panel(page).getByRole("alert")).toContainText("Not saved");
  // The crop is still there to try again.
  await page.getByRole("button", { name: "Save photo" }).click();
  await expect(page.getByAltText("Your profile photo")).toBeVisible();
});

test("inside a company the three choices are offered, the company first", async ({ page }) => {
  const server = await open(page);
  await expect(page.getByRole("radio")).toHaveCount(3);
  await expect(page.getByRole("radio", { name: /Only people at Hanbit Foods/ })).toBeChecked();
  await page.getByRole("radio", { name: /People at other companies too/ }).check();
  await expect(panel(page).getByRole("status")).toHaveText("Saved.");
  expect(server.sharing).toBe("KLORN");
});

test("a photo left without a company's plan can only be removed", async ({ page }) => {
  await open(page, {
    server: {
      company: null,
      sharing: "NONE",
      image: `data:image/png;base64,${(await portrait(page, 64, 64)).toString("base64")}`,
    },
  });
  await expect(panel(page)).toContainText("Nobody sees this photo now");
  await expect(page.getByRole("radio")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Choose photo|Change photo/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Remove photo" }).click();
  await expect(page.getByAltText("Your profile photo")).toHaveCount(0);
  await expect(panel(page)).toContainText("Profile photos are for companies on a Klorn team plan.");
  await expect(panel(page)).not.toContainText("this photo");
});

test("a company's limit takes the wider choice away and is explained", async ({ page }) => {
  const server = await open(page, {
    server: { company: { name: "Hanbit Foods", limit: "KLORN" }, sharing: "COMPANY" },
  });
  await expect(page.getByRole("radio")).toHaveCount(3);
  await expect(page.getByRole("radio", { name: /Only people at Hanbit Foods/ })).toBeChecked();
  // The owner lowers the limit while this page is open.
  if (server.company) server.company.limit = "COMPANY";
  server.refuse = { status: 409, json: { error: "x", code: "SHARING_ABOVE_COMPANY_LIMIT" } };
  await page.getByRole("radio", { name: /People at other companies too/ }).click();
  await expect(panel(page).getByRole("alert")).toContainText("no longer available");
  await expect(page.getByRole("radio")).toHaveCount(2);
  await expect(panel(page)).toContainText("Hanbit Foods allows sharing inside the company only.");
});

test("the owner sets the company's limit in Settings › Team", async ({ page }) => {
  const server = await open(page, {
    path: "/settings/team",
    server: { company: { name: "Hanbit Foods", limit: "COMPANY" } },
  });
  const limit = page.getByLabel("How widely members may share their profile photo");
  await expect(limit).toHaveValue("COMPANY");
  await limit.selectOption("KLORN");
  await expect(limit).toHaveValue("KLORN");
  expect(server.limits).toEqual([{ photoSharing: "KLORN" }]);
});

test("nothing of it shows while the server keeps photos closed", async ({ page }) => {
  await open(page, { user: { profilePhotos: false } });
  await expect(page.locator("#profile-name")).toBeVisible();
  await expect(panel(page)).toHaveCount(0);
  await page.goto("/settings/team");
  await expect(page.getByText("Hanbit Foods")).toHaveCount(0);
  await expect(page.locator("#org-photo-limit")).toHaveCount(0);
});

for (const locale of ["ko", "en", "zh"] as const) {
  for (const colorScheme of ["light", "dark"] as const) {
    test(`reads well at every width (${locale}, ${colorScheme})`, async ({ page }) => {
      await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
      await open(page, {
        locale,
        server: { company: { name: "한빛식품", limit: "KLORN" }, sharing: "COMPANY" },
      });
      const words = LOCALES[locale] as Record<string, string>;
      await expect(panel(page)).toContainText(words["settings.photo.sharing.title"] ?? "?");
      const picture = await portrait(page);
      for (const width of [1600, 1000, 390]) {
        await page.setViewportSize({ width, height: 900 });
        await pick(page, picture);
        await page.getByTestId("photo-crop").waitFor();
        const shot = async (state: string) => {
          expect((await lowestContrast(panel(page))).ratio).toBeGreaterThanOrEqual(4.5);
          const overflow = await page.evaluate(
            () => document.documentElement.scrollWidth - window.innerWidth,
          );
          expect(overflow).toBeLessThanOrEqual(0);
          if (process.env.PHOTO_SHOTS) {
            await panel(page).scrollIntoViewIfNeeded();
            await page.screenshot({
              path: `${process.env.PHOTO_SHOTS}/${state}-${width}-${colorScheme}-${locale}.png`,
            });
          }
        };
        await shot("crop");
        await page.getByRole("button", { name: words["settings.photo.crop.save"] }).click();
        await page.getByAltText(words["settings.photo.alt"] ?? "?").waitFor();
        await shot("saved");
      }
    });
  }
}
