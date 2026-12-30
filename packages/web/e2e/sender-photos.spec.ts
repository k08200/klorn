import { expect, type Page, test } from "@playwright/test";
import {
  FLAGS_ON,
  type Flags,
  listMail,
  mailbox,
  signedInUser,
  signIn,
} from "./support/mail-cleanup";

/**
 * The photos of senders (PROFILE_PHOTOS_ENABLED) on the people home, in the mail
 * table and in the open mail. The server decides who gets one; under test is
 * that a page asks once, that everyone else keeps their initials, and that a
 * closed flag asks nothing. Every API call is mocked, with made-up people.
 */

const ROWS = [
  ["박서연", "seoyeon@hanbit.example", "계약서 수정본, 오늘 확인 가능할까요?"],
  ["Dana Park", "dana@orbit.example", "Two times that suit you"],
  ["이준호", "junho@mirae.example", "커피챗 어떠세요?"],
  ["최민지", "minji@studio.example", "명함 견적 문의드립니다"],
] as const;
const MAIL = ROWS.map(([name, address, subject], i) =>
  listMail(`e-${i + 1}`, subject, {
    from: `${name} <${address}>`,
    senderEmail: address,
    tier: "PUSH",
    snippet: "Made-up words",
    date: new Date(Date.now() - (i + 1) * 600_000).toISOString(),
  }),
);
/** Shared with this user: the first two. */
const SHARED: Record<string, string> = { "e-1": "p-1", "e-2": "p-2" };

const need = (i: number) => ({
  id: `pushMail:e-${i}`,
  kind: "pushMail",
  sourceId: `e-${i}`,
  title: ROWS[i - 1]?.[2],
  why: "",
  from: `${ROWS[i - 1]?.[0]} <${ROWS[i - 1]?.[1]}>`,
  tier: "PUSH",
  inboxAccountId: null,
  inboxLabel: null,
  primaryAction: "reply",
  href: `/email/e-${i}`,
  at: new Date(Date.now() - i * 600_000).toISOString(),
  overdue: false,
});

interface Asked {
  emailIds: string[];
  known: string[];
}

/** Two made-up faces, drawn by the browser itself. */
async function faces(page: Page): Promise<Record<string, string>> {
  await page.goto("about:blank");
  return page.evaluate(() => {
    const draw = (back: string, hair: string, shirt: string) => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 256;
      const c = canvas.getContext("2d");
      if (!c) throw new Error("no canvas");
      c.fillStyle = back;
      c.fillRect(0, 0, 256, 256);
      const oval = (fill: string, x: number, y: number, rx: number, ry: number) => {
        c.fillStyle = fill;
        c.beginPath();
        c.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
        c.fill();
      };
      oval(shirt, 128, 262, 98, 74);
      oval(hair, 128, 108, 66, 76);
      oval("#e3b08f", 128, 124, 52, 64);
      oval("#2b2220", 108, 118, 5, 6);
      oval("#2b2220", 148, 118, 5, 6);
      c.strokeStyle = "#8c3b34";
      c.lineWidth = 4;
      c.beginPath();
      c.arc(128, 142, 20, 0.25, Math.PI - 0.25);
      c.stroke();
      return canvas.toDataURL("image/webp", 0.86);
    };
    return {
      "p-1": draw("#8fc3b4", "#33251f", "#2d4a63"),
      "p-2": draw("#e8c98d", "#7a3d22", "#4b3b66"),
    };
  });
}

async function open(
  page: Page,
  path: string,
  options: {
    photos?: boolean;
    images?: Record<string, string>;
    lang?: "ko" | "en";
    theme?: "light" | "dark";
  } = {},
): Promise<Asked[]> {
  const { photos = true, lang = "ko", theme = "light" } = options;
  const images = options.images ?? (await faces(page));
  const asked: Asked[] = [];
  const flags = {
    ...FLAGS_ON,
    shellV3: true,
    mailV3: true,
    peopleHome: true,
    profilePhotos: photos,
  };
  const box = mailbox(MAIL).handler;
  const detail = (i: number) => ({
    ...MAIL[i - 1],
    threadId: null,
    cc: null,
    body: "Two times that suit you, please.",
    renderHtml: null,
    unsubscribe: null,
    attachments: [],
  });
  const fixed: Record<string, unknown> = {
    "/api/today/needs-you": {
      needsYouCount: 4,
      items: [1, 2, 3, 4].map(need),
      incomplete: [],
      generatedAt: "",
    },
    "/api/commitments/due-soon": { items: [] },
    "/api/email/waiting-on": { minDays: 2, items: [] },
    "/api/calendar": { events: [] },
    "/api/notifications": { notifications: [], unread: 0 },
    "/api/email/e-1": detail(1),
    "/api/email/e-3": detail(3),
    "/api/email/e-1/caution": { emailId: "e-1", caution: null },
    "/api/email/e-3/caution": { emailId: "e-3", caution: null },
  };
  await signIn(page, {
    flags: flags as unknown as Flags,
    lang,
    theme,
    lane: "ALL",
    handler: (call) => {
      if (call.path === "/api/auth/me") {
        return {
          body: { user: { ...signedInUser(flags as unknown as Flags), entitled: true } },
        };
      }
      if (call.method === "GET" && call.path in fixed) return { body: fixed[call.path] };
      return box(call);
    },
  });
  // Registered last, so it answers before the mock above.
  await page.route("**/api/profile-photo/senders", (route) => {
    const body = route.request().postDataJSON() as Asked;
    asked.push(body);
    const shown = body.emailIds.filter((id) => SHARED[id]);
    return route.fulfill({
      json: {
        photos: Object.fromEntries(shown.map((id) => [id, SHARED[id]])),
        images: Object.fromEntries(
          shown
            .map((id) => SHARED[id] ?? "")
            .filter((id) => !body.known.includes(id))
            .map((id) => [id, images[id]]),
        ),
      },
    });
  });
  await page.goto(path);
  return asked;
}

const photo = (page: Page) => page.getByTestId("sender-photo");
const drawn = (page: Page) =>
  photo(page).evaluateAll((all) =>
    all.every((img) => (img as HTMLImageElement).naturalWidth === 256),
  );

test("Home shows the photos people share and asks once for all of them", async ({ page }) => {
  const asked = await open(page, "/today");
  const face = page.getByTestId("people-face");
  await expect(face).toHaveCount(4);
  await expect(face.nth(0).getByTestId("sender-photo")).toBeVisible();
  await expect(face.nth(1).getByTestId("sender-photo")).toBeVisible();
  await expect(face.nth(2).getByTestId("sender-photo")).toHaveCount(0);
  await expect(face.nth(2).locator(".ph-face")).not.toBeEmpty();
  expect(await drawn(page)).toBe(true);
  // The open mail of the first person carries the same face.
  await expect(page.locator(".ph-letter-head").getByTestId("sender-photo")).toBeVisible();
  expect(asked).toHaveLength(1);
  expect([...(asked[0]?.emailIds ?? [])].sort()).toEqual(["e-1", "e-2", "e-3", "e-4"]);
  // The name stays the button's name: the picture adds nothing to read.
  await expect(page.getByRole("button", { name: /박서연/ }).first()).toBeVisible();
});

test("the mail table and the open mail show them too", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  const asked = await open(page, "/email");
  const row = page.getByTestId("mail-row");
  await expect(row.nth(0).getByTestId("sender-photo")).toBeVisible();
  await expect(row.nth(1).getByTestId("sender-photo")).toBeVisible();
  await expect(row.nth(2).getByTestId("sender-photo")).toHaveCount(0);
  const [face, circle] = await Promise.all([
    row.nth(0).getByTestId("sender-photo").boundingBox(),
    row.nth(0).locator(".ph-face").boundingBox(),
  ]);
  expect(face).toEqual(circle);
  const ids = asked.flatMap((body) => body.emailIds);
  expect(ids.length).toBe(new Set(ids).size);
  await row.nth(0).getByRole("link").click();
  await expect(page.locator("header").getByTestId("sender-photo")).toBeVisible();
});

test("a picture that cannot be drawn gives the initials back", async ({ page }) => {
  await open(page, "/today", {
    images: {
      "p-1": "data:image/webp;base64,UklGRgAAAABXRUJQ",
      "p-2": "data:image/jpeg;base64,/9j/",
    },
  });
  const face = page.getByTestId("people-face");
  await expect(face).toHaveCount(4);
  await expect(photo(page)).toHaveCount(0);
  await expect(face.nth(0).locator(".ph-face")).not.toBeEmpty();
});

test("a closed flag asks for nothing and changes nothing", async ({ page }) => {
  const asked = await open(page, "/today", { photos: false });
  await expect(page.getByTestId("people-face")).toHaveCount(4);
  await expect(page.locator(".ph-letter-head")).toBeVisible();
  expect(asked).toEqual([]);
  await expect(photo(page)).toHaveCount(0);
});

for (const lang of ["ko", "en"] as const) {
  for (const theme of ["light", "dark"] as const) {
    test(`fits every width (${lang}, ${theme})`, async ({ page }) => {
      const images = await faces(page);
      for (const [name, path] of [
        ["home", "/today"],
        ["mail", "/email"],
        ["open", "/email/e-1"],
      ] as const) {
        await open(page, path, { images, lang, theme });
        for (const width of [1600, 1000, 390]) {
          await page.setViewportSize({ width, height: 900 });
          // The phone's mail rows have no face at all: only names and words.
          if (name === "mail" && width === 390) {
            await expect(page.getByTestId("mail-row").first()).toBeVisible();
          } else {
            await expect(photo(page).filter({ visible: true }).first()).toBeVisible();
          }
          const over = await page.evaluate(
            () => document.documentElement.scrollWidth - window.innerWidth,
          );
          expect(over).toBeLessThanOrEqual(0);
          if (process.env.PHOTO_SHOTS) {
            await page.waitForTimeout(250);
            await page.screenshot({
              path: `${process.env.PHOTO_SHOTS}/${name}-${width}-${theme}-${lang}.png`,
            });
          }
        }
      }
    });
  }
}
