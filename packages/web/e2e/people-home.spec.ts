import { expect, type Page, test } from "@playwright/test";
import { shot } from "./support/mail-cleanup";

/**
 * The People home (PEOPLE_HOME; founder design v10): who waits on the strip,
 * their mail and its answers on the sheet. The rule under test is the send:
 * picking an answer sends nothing, Send sends exactly what is on screen, and the
 * next person opens. Signed in with every API call mocked.
 */

const USER = {
  id: "user-1",
  email: "first-user@example.com",
  name: "First User",
  plan: "PRO",
  role: "USER",
  entitled: true,
  googleConnected: true,
  hasAnyMailSource: true,
  unifiedHome: true,
  mailV2: true,
  shellV3: true,
};

const mail = (id: string, from: string, title: string) => ({
  id: `pushMail:${id}`,
  kind: "pushMail",
  sourceId: id,
  title,
  why: "Asked you a question",
  from,
  tier: "PUSH",
  inboxAccountId: null,
  inboxLabel: null,
  primaryAction: "reply",
  href: `/email/${id}`,
  at: new Date(Date.now() - 60_000).toISOString(),
  overdue: false,
});

/** What the mocked server does next; tests change it while the page runs. */
interface Server {
  items: ReturnType<typeof mail>[];
  sent: unknown[];
  /** Undo send: each reply is held a second, and this is what the server says of it. */
  held?: { status: string; errorCode: string | null };
  /** An Undo comes in time. */
  undone?: boolean;
  /** Mails whose answers were asked for: each is a model call. */
  asked: string[];
  /** Resolves when the send may answer, with its status. */
  sendAnswer: Promise<number>;
  cautionStatus: number;
  answersStatus: number;
  /** Everything the strip can hold: a deadline, an event, mail set aside. */
  full?: boolean;
  /** The auto-delete overview, when the server has one. */
  tidy?: unknown;
  /** Today's events and what was asked before them. */
  events?: unknown[];
  asks?: unknown[];
}

async function open(
  page: Page,
  user: Record<string, unknown> = { ...USER, peopleHome: true },
  full = false,
  path = "/today",
) {
  const server: Server = {
    items: [
      mail("e1", "Dana Park <dana@example.com>", "Contract"),
      mail("e2", "Sam Ellis <sam@example.com>", "Lunch"),
    ],
    sent: [],
    asked: [],
    answersStatus: 200,
    sendAnswer: Promise.resolve(200),
    cautionStatus: 200,
    full,
  };
  if (full) {
    server.items.push(
      mail("e3", "Ari Mills <ari@example.com>", "Review"),
      mail("e4", "Jo Hart <jo@example.com>", "Draft"),
      mail("e5", "Max Ode <max@example.com>", "Print"),
    );
  }
  await page.addInitScript(() => {
    localStorage.setItem("klorn-token", "test-token");
    localStorage.setItem("klorn-profile", JSON.stringify({ language: "en" }));
  });
  await page.route(/\/api\//, async (route) => {
    const url = new URL(route.request().url());
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body });
    const id = /^\/api\/email\/(e\d)(?:\/|$)/.exec(url.pathname)?.[1];
    if (url.pathname === "/api/auth/me") return json({ user });
    if (url.pathname === "/api/today/needs-you") {
      // An API without the flag sends neither the sender nor the lane.
      const items = user.peopleHome
        ? server.items
        : server.items.map(({ from: _from, tier: _tier, ...row }) => row);
      return json({ items, needsYouCount: items.length, incomplete: [], generatedAt: "" });
    }
    if (url.pathname === "/api/email/send") {
      server.sent.push(route.request().postDataJSON());
      const status = await server.sendAnswer;
      if (server.held) {
        const sendAt = new Date(Date.now() + 2000).toISOString();
        return json({ held: true, outboxId: "h-1", sendAt, delaySeconds: 2 }, 202);
      }
      return json(status === 200 ? { success: true, messageId: "m-1" } : { error: "no" }, status);
    }
    if (url.pathname === "/api/email/outbox/h-1" && server.held) {
      return json({ outboxId: "h-1", sendAt: null, result: null, ...server.held });
    }
    if (url.pathname === "/api/email/outbox/h-1/cancel") {
      return server.undone ? json({ cancelled: true }) : json({ error: "late" }, 409);
    }
    if (url.pathname === "/api/email/tidy" && server.tidy) {
      return json({ success: true, data: server.tidy });
    }
    if (url.pathname === "/api/calendar" && server.events) return json({ events: server.events });
    if (url.pathname === "/api/briefing/meeting-questions" && server.asks) {
      return json({ meetings: server.asks });
    }
    if (server.full) {
      const later = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
      const full: Record<string, unknown> = {
        "/api/email/waiting-on": {
          minDays: 2,
          items: ["Kim Lee <kim@web.example>", "Rose Li <rose@web.example>"].map((to, i) => ({
            gmailId: `s${i}`,
            threadId: `t${i}`,
            to,
            subject: "Budget",
            sentAt: later(-96),
            daysWaiting: 4,
            inbox: "primary",
          })),
        },
        "/api/commitments/due-soon": {
          items: [
            {
              id: "c1",
              title: "Send the invoice",
              dueAt: later(30),
              dueText: "",
              dueBucket: "thisWeek",
              dueDays: 1,
              evidence: null,
              origin: "mail",
              counterpartyName: null,
              counterpartyEmail: null,
              emailId: "e9",
              subject: null,
              linkedInboxAccountId: null,
            },
          ],
        },
        "/api/email": {
          emails: [],
          total: 12,
          page: 1,
          pageSize: 50,
          hasMore: false,
          source: "gmail",
        },
      };
      if (url.pathname in full) return json(full[url.pathname]);
    }
    if (id && url.pathname.endsWith("/caution")) {
      return json({ emailId: id, caution: null }, server.cautionStatus);
    }
    if (id && url.pathname.endsWith("/answer-choices")) {
      server.asked.push(id);
      if (server.answersStatus !== 200) return json({ error: "slow down" }, server.answersStatus);
      return json({
        emailId: id,
        to: id === "e1" ? "dana@example.com" : "sam@example.com",
        subject: "Re: Contract",
        question: id === "e1" ? "Move payment to 45 days?" : "Lunch on Friday?",
        change: null,
        highlights: ["45 days"],
        choices: [
          { label: "Yes", reply: "Yes, that works." },
          { label: "No", reply: "I would rather keep 30 days." },
        ],
        cached: false,
      });
    }
    if (id) {
      return json({
        id,
        gmailId: `g-${id}`,
        threadId: null,
        linkedInboxAccountId: null,
        from: "Dana Park <dana@example.com>",
        senderEmail: "dana@example.com",
        to: USER.email,
        subject: "Contract",
        body: "Can we move payment to 45 days?",
        snippet: null,
        date: new Date().toISOString(),
        attachments: [],
      });
    }
    return json({ error: "not mocked" }, 404);
  });
  await page.goto(path);
  return server;
}

test.describe("the first start", () => {
  // The app's worker fetches the frame's file by itself, and what a worker asks
  // for is not seen by page.route: Home would be held back here for ever.
  test.use({ serviceWorkers: "block" });

  test("the first start on a device lands on Home, also when the frame comes late", async ({
    page,
  }) => {
    let moves = () => {};
    const moving = new Promise<void>((done) => {
      moves = done;
    });
    let arrives = () => {};
    const arrived = new Promise<void>((done) => {
      arrives = done;
    });
    // What draws the page inside the frame comes only once the move to Home has begun …
    await page.route("**/_next/static/chunks/*.js", async (route) => {
      const answer = await route.fetch();
      const body = await answer.text();
      if (body.includes("people-account-menu")) {
        await moving;
        arrives();
      }
      await route.fulfill({ response: answer, body });
    });
    // … and Home itself later still.
    await page.route(
      // The static site keeps the data of a page in a file of its own.
      (url) => url.pathname === "/today" || url.pathname === "/today.txt",
      async (route) => {
        moves();
        await arrived;
        await new Promise((done) => setTimeout(done, 700));
        await route.continue();
      },
    );
    await open(page, { ...USER, peopleHome: true }, false, "/");
    await expect(page.getByTestId("people-face")).toHaveCount(2);
    await expect(page).toHaveURL(/\/today$/);
    // The very next thing in this window: the approvals, asked for on purpose.
    await page.evaluate(() => {
      (window as unknown as { next: { router: { push(to: string): void } } }).next.router.push(
        "/inbox",
      );
    });
    await expect(page).toHaveURL(/\/assistant\/approvals$/);
    await page.goto("/inbox?from=notice");
    await expect(page).toHaveURL(/\/assistant\/approvals\?from=notice$/);
    // A file may still be on its way.
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });
});

test("picking an answer sends nothing; Send sends what is on screen and opens the next person", async ({
  page,
}) => {
  const { sent, asked } = await open(page);
  await expect(page.getByTestId("people-face")).toHaveCount(2);
  // Home opened this mail by itself: its answers are there without a click, asked for once.
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Move payment to 45 days?");
  expect(asked).toEqual(["e1"]);
  await expect(page.locator("mark")).toHaveText("45 days");

  await page.getByRole("button", { name: "No I would rather" }).click();
  await expect(page.getByTestId("people-send-card")).toContainText("I would rather keep 30 days.");
  expect(sent).toHaveLength(0);

  await page.getByRole("button", { name: "Edit" }).click();
  await page.getByLabel("Your message").fill("30 days, please.");
  // Looking at someone else and coming back keeps the words.
  await page.getByTestId("people-face").nth(1).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Lunch on Friday?");
  await page.getByTestId("people-face").first().click();
  await expect(page.getByLabel("Your message")).toHaveValue("30 days, please.");
  expect(sent).toHaveLength(0);
  await page.getByRole("button", { name: "Send reply" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Lunch on Friday?");
  await expect(page.getByTestId("people-face")).toHaveCount(1);
  expect(sent).toEqual([
    {
      to: "dana@example.com",
      subject: "Re: Contract",
      body: "30 days, please.",
      linkedInboxAccountId: "primary",
      inReplyToEmailId: "e1",
    },
  ]);
});

test("a plan without written answers keeps the button, and nothing is asked", async ({ page }) => {
  const { asked } = await open(page, { ...USER, plan: "FREE", entitled: false, peopleHome: true });
  await expect(page.getByRole("button", { name: "Suggest answers" })).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Contract");
  expect(asked).toEqual([]);
});

test("Update in the menu: loads a newer Klorn at once, else says it is the newest", async ({
  page,
}) => {
  let build = "";
  await page.route("**/build-mark.json", (r) => r.fulfill({ json: { build } }));
  await open(page);
  const press = () => page.getByRole("button", { name: "Update Klorn" }).click();
  await page.getByTestId("people-account-menu").click();
  await press();
  await expect(page.getByText("Could not check.", { exact: false })).toBeVisible();
  await page.evaluate(() => {
    (window as { __same?: boolean }).__same = true;
  });
  const same = () => page.evaluate(() => (window as { __same?: boolean }).__same === true);
  // The mark of this very page: nothing to load.
  build = await page.evaluate(async () => {
    const js = await (await fetch("/build-mark.js")).text();
    return /"([0-9a-f]+)"/.exec(js)?.[1] ?? "";
  });
  await press();
  await expect(page.getByText("You have the newest version.")).toBeVisible();
  expect(await same()).toBe(true);
  await shot(page, "people-home-update");
  build = "feedfacefeedface";
  const loaded = page.waitForEvent("load");
  await press();
  await loaded;
  expect(await same()).toBe(false);
});

test("a short answer to a quote request does not take the customer away", async ({ page }) => {
  const server = await open(page);
  const request = {
    ...mail("e1", "Dana Park <dana@example.com>", "Contract"),
    id: "replyDeadline:e1",
    kind: "replyDeadline",
    at: new Date(Date.now() + 3_600_000).toISOString(),
  };
  server.items = [request, server.items[1]];
  await page.reload();
  const faces = page.getByTestId("people-face");
  await expect(faces).toHaveCount(2);
  await page.getByRole("button", { name: "Write my own" }).click();
  await page.getByLabel("Your message").fill("Got it, quote coming today.");
  server.items = [{ ...request, quoteStatus: "awaitingQuote" } as typeof request, server.items[1]];
  await page.getByRole("button", { name: "Send reply" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(/^Lunch/);
  // Still open on the server: back on the strip, and it says why.
  await expect(faces).toHaveCount(2);
  await faces.first().click();
  await expect(page.getByText("The quote hasn’t gone out yet.", { exact: false })).toBeVisible();
  await shot(page, "people-quote-owed");
  // The words that left are not offered again. Then the quote goes out.
  await page.getByRole("button", { name: "Write my own" }).click();
  await expect(page.getByLabel("Your message")).toHaveValue("");
  await page.getByLabel("Your message").fill("Your quote: $690.");
  server.items = [server.items[1]];
  await page.getByRole("button", { name: "Send reply" }).click();
  await expect(faces).toHaveCount(1);
  expect(server.sent).toHaveLength(2);
});

test("whoever is still owed a quote comes back, also when the list answers before the page draws", async ({
  page,
}) => {
  // React draws on a message to itself: held back here, so that the answer is first.
  await page.addInitScript(() => {
    const post = MessagePort.prototype.postMessage;
    MessagePort.prototype.postMessage = function (this: MessagePort, message: unknown) {
      const late = (window as { drawsLate?: boolean }).drawsLate === true;
      if (late) setTimeout(() => post.call(this, message), 500);
      else post.call(this, message);
    };
  });
  const server = await open(page);
  const request = { ...server.items[0], id: "replyDeadline:e1", kind: "replyDeadline" };
  server.items = [request, server.items[1]];
  await page.reload();
  const faces = page.getByTestId("people-face");
  await expect(faces).toHaveCount(2);
  await page.getByRole("button", { name: "Write my own" }).click();
  await page.getByLabel("Your message").fill("Got it, quote coming today.");
  server.items = [{ ...request, quoteStatus: "awaitingQuote" } as typeof request, server.items[1]];
  await page.evaluate(() => {
    (window as { drawsLate?: boolean }).drawsLate = true;
  });
  await page.getByRole("button", { name: "Send reply" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(/^Lunch/);
  await expect(faces).toHaveCount(2);
});

test("the number follows a held reply at once, and Undo brings it back", async ({ page }) => {
  const server = await open(page);
  // The server's list names the mail until the reply has left.
  server.held = { status: "HELD", errorCode: null };
  server.undone = true;
  const home = page.locator(".ph-nav").getByRole("link", { name: /^Home/ });
  await expect(home).toContainText("2");
  await page.getByRole("button", { name: "Write my own" }).click();
  await page.getByLabel("Your message").fill("Fine with me.");
  await page.getByRole("button", { name: "Send reply" }).click();
  await expect(page.getByTestId("people-face")).toHaveCount(1);
  await expect(home).toContainText("1", { timeout: 1_000 });
  await expect(page).toHaveTitle(/1/);
  await page.getByTestId("undo-send-toast").getByRole("button", { name: "Undo" }).click();
  await expect(page.getByTestId("people-face")).toHaveCount(2);
  await expect(home).toContainText("2");
});

test("a held reply that fails late comes back with its words; one that left does not", async ({
  page,
}) => {
  const server = await open(page);
  const heading = page.getByRole("heading", { level: 1 });
  const faces = page.getByTestId("people-face");
  // Still in line on the server well after the countdown.
  server.held = { status: "PENDING", errorCode: null };
  await page.getByRole("button", { name: "Write my own" }).click();
  await page.getByLabel("Your message").fill("Two hours of words.");
  await page.getByRole("button", { name: "Send reply" }).click();
  await expect(heading).toHaveText(/^Lunch/);
  await page.waitForTimeout(6000);
  server.held = { status: "FAILED", errorCode: "REFUSED" };
  await expect(page.getByText("wasn't sent", { exact: false })).toBeVisible({ timeout: 12_000 });
  await expect(faces).toHaveCount(2);
  await expect(page.getByLabel("Your message")).toHaveValue("Two hours of words.");

  // Sent for certain, and the quote is still owed: the next answer starts empty.
  server.held = { status: "SENT", errorCode: null };
  server.items = [
    {
      ...server.items[0],
      id: "replyDeadline:e1",
      kind: "replyDeadline",
      at: new Date(Date.now() + 3_600_000).toISOString(),
      quoteStatus: "awaitingQuote",
    } as (typeof server.items)[number],
    server.items[1],
  ];
  await page.getByRole("button", { name: "Send reply" }).click();
  await expect(page.getByText("Sent.", { exact: true })).toBeVisible();
  await expect(faces).toHaveCount(2, { timeout: 10_000 });
  await faces.first().click();
  await page.getByRole("button", { name: "Write my own" }).click();
  await expect(page.getByLabel("Your message")).toHaveValue("");
});

test("an undo that comes too late does not offer the sent words again", async ({ page }) => {
  const server = await open(page);
  server.held = { status: "SENT", errorCode: null };
  server.items = [
    {
      ...server.items[0],
      id: "replyDeadline:e1",
      kind: "replyDeadline",
      at: new Date(Date.now() + 3_600_000).toISOString(),
      quoteStatus: "awaitingQuote",
    } as (typeof server.items)[number],
    server.items[1],
  ];
  await page.reload();
  await page.getByRole("button", { name: "Write my own" }).click();
  await page.getByLabel("Your message").fill("Got it, quote coming today.");
  await page.getByRole("button", { name: "Send reply" }).click();
  await page.getByTestId("undo-send-toast").getByRole("button", { name: "Undo" }).click();
  await expect(page.getByText("Too late to undo", { exact: false })).toBeVisible();
  const faces = page.getByTestId("people-face");
  await expect(faces).toHaveCount(2, { timeout: 12_000 });
  await faces.first().click();
  await page.getByRole("button", { name: "Write my own" }).click();
  await expect(page.getByLabel("Your message")).toHaveValue("");
});

test("nobody waits: what the other side asked before the meeting, with their mail", async ({
  page,
}) => {
  const server = await open(page);
  const at = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
  server.items = [];
  server.events = [
    {
      id: "ev1",
      title: "Investor meeting",
      startTime: at(1),
      endTime: at(45),
      location: "Google Meet",
      meetingLink: "https://meet.google.com/abc-defg-hij",
      allDay: false,
    },
  ];
  await page.reload();
  // A server that does not offer it: the quiet page as before.
  const heading = page.getByRole("heading", { level: 1 });
  await expect(heading).toHaveText("No email needs a reply now");
  server.asks = [
    {
      eventId: "ev1",
      asked: {
        emailId: "e7",
        from: "Hazel Kang",
        receivedAt: at(-1500),
        questions: [
          "What is your revenue goal for the first half of next year?",
          "How many people do you want to hire?",
        ],
      },
    },
  ];
  await page.reload();
  await expect(heading).toHaveText("2 questions before your meeting");
  await expect(page.getByTestId("people-meeting-questions").getByRole("listitem")).toHaveText([
    "What is your revenue goal for the first half of next year?",
    "How many people do you want to hire?",
  ]);
  await expect(page.getByText("Hazel Kang")).toBeVisible();
  await expect(page.locator(".ph-answer .ph-link")).toHaveAttribute("href", "/email/e7");
  await shot(page, "people-meeting");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(heading).toBeVisible();
  await shot(page, "people-meeting-390");
  // Questions for another event are not this one's.
  server.asks = [{ ...(server.asks[0] as object), eventId: "ev2" }];
  await page.reload();
  await expect(heading).toHaveText("No email needs a reply now");
});

test("one click, one send: nothing can send again while it is on its way", async ({ page }) => {
  const server = await open(page);
  let answer = (_status: number) => {};
  server.sendAnswer = new Promise((resolve) => {
    answer = resolve;
  });
  await page.getByRole("button", { name: "Yes Yes, that works." }).click();
  await page.getByRole("button", { name: "Send reply" }).click();
  await expect(page.getByRole("button", { name: "No", exact: true })).toBeDisabled();
  // Away and back: the same mail is still on its way.
  await page.getByTestId("people-face").nth(1).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Lunch on Friday?");
  await page.getByTestId("people-face").first().click();
  await expect(page.getByRole("button", { name: /Sending/ })).toBeDisabled();
  await page.getByTestId("people-face").nth(1).click();

  // Nobody knows if it went out (502), after the user moved on: they hear to check
  // Sent, never "couldn't send", stay put, and keep the words.
  answer(502);
  await expect(page.getByText("may already have been sent", { exact: false })).toBeVisible();
  await expect(page.getByText("Couldn't send to Dana Park.", { exact: false })).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Lunch on Friday?");
  await page.getByTestId("people-face").first().click();
  await expect(page.getByTestId("people-send-card")).toContainText("Yes, that works.");
  expect(server.sent).toHaveLength(1);
});

test("new mail never takes the place of the mail on screen", async ({ page }) => {
  await page.clock.install();
  const server = await open(page);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Move payment to 45 days?");
  await page.getByRole("button", { name: "No I would rather" }).click();
  await page.getByRole("button", { name: "Edit" }).click();
  await page.getByLabel("Your message").fill("30 days");
  // Someone else is first now, and the open mail has left the list.
  server.items = [
    mail("e3", "Lee Han <lee@example.com>", "Urgent"),
    mail("e2", "Sam Ellis <sam@example.com>", "Lunch"),
  ];
  await page.clock.runFor(130_000);
  await expect(page.getByTestId("people-face").first()).toContainText("Lee Han");
  await expect(page.getByLabel("Your message")).toHaveValue("30 days");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Move payment to 45 days?");
});

test("says so when answers are over the limit, and tries again", async ({ page }) => {
  const server = await open(page);
  server.answersStatus = 429;
  await expect(page.getByText("Too many at once.", { exact: false })).toBeVisible();
  server.answersStatus = 200;
  await page
    .getByRole("button", { name: "Try again" })
    .or(page.getByRole("button", { name: "Retry" }))
    .click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Move payment to 45 days?");
});

test("reads the list under one key, and the strip's sources only where it shows", async ({
  page,
}) => {
  const reads: string[] = [];
  page.on("request", (request) => reads.push(new URL(request.url()).pathname));
  await open(page);
  await expect(page.getByTestId("people-face")).toHaveCount(2);
  expect(reads.filter((path) => path === "/api/today/needs-you")).toHaveLength(1);
  expect(reads).toContain("/api/email/waiting-on");
  reads.length = 0;
  await page.goto("/settings");
  await expect(page.locator("[data-strip=none]")).toBeVisible();
  // The badge's number is still read; its answer has arrived, so the page has settled.
  const onSettings = () => reads.slice(reads.indexOf("/settings"));
  await expect.poll(onSettings).toContain("/api/today/needs-you");
  await expect(page.getByRole("navigation").getByText("2", { exact: true }).first()).toBeVisible();
  // From the new page on: Home may still have been asking as it was left.
  expect(onSettings()).not.toContain("/api/email/waiting-on");
});

test("says what auto-delete moved, and asks without a second primary button", async ({ page }) => {
  const server = await open(page, { ...USER, peopleHome: true, mailAutoTidy: true });
  server.tidy = {
    settings: { promotions: true, codes: true },
    stoppedAt: null,
    questions: [
      { id: "s1", address: "news@shop.example", name: "Shop", topic: "", count: 4, subjects: [] },
    ],
    senders: [],
    moved: [],
    movedLastDay: 3,
  };
  await page.reload();
  const notice = page.getByRole("region", { name: "Auto-delete" });
  await expect(notice).toContainText("3 mails moved to Trash in the last 24 hours.");
  const [keep, remove] = [/^Keep mail/, /^Auto-delete mail/].map((name) =>
    notice.getByRole("button", { name }),
  );
  const fill = (button: typeof keep) =>
    button.evaluate((node) => getComputedStyle(node).backgroundColor);
  expect(await fill(remove)).toBe(await fill(keep));
});

for (const width of [1600, 1366, 1200, 1000, 700]) {
  test(`no tile of the strip is cut at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await open(page, { ...USER, peopleHome: true, dueDigest: true }, true);
    await expect(page.getByTestId("people-more")).toBeVisible();
    await expect(page.getByText("Kim Lee")).toBeVisible();
    await expect(page.locator(".ph-group-tile")).toHaveCount(2);
    await shot(page, `people-strip-${width}`);
    const edge = await page.locator(".ph-scroll").evaluate((pane) => {
      const right = pane.getBoundingClientRect().right;
      return [...pane.querySelectorAll(".ph-group-tile")]
        .map((tile) => tile.getBoundingClientRect())
        .filter((box) => box.width > 0)
        .map((box) => right - box.right);
    });
    for (const room of edge) expect(room).toBeGreaterThanOrEqual(0);
    // At 1200 the deadline, the first tile, is still there.
    if (width >= 1200) await expect(page.getByText("Send the invoice")).toBeVisible();
  });
}

for (const [alerts, permission] of [
  ["alerts not yet asked for", "default"],
  ["alerts refused", "denied"],
] as const) {
  test(`a small window, ${alerts}: the main button is above the tab bar`, async ({ page }) => {
    // The browser decides this one itself (a headless one refuses): say which case it is.
    await page.addInitScript((value) => {
      Object.defineProperty(Notification, "permission", { get: () => value });
    }, permission);
    await page.setViewportSize({ width: 480, height: 520 });
    // Without ready answers the button is what the mail offers.
    await open(page, { ...USER, plan: "FREE", entitled: false, peopleHome: true });
    const button = page.getByRole("button", { name: "Suggest answers" });
    await expect(button).toBeVisible();
    const above = async () => {
      const box = await button.boundingBox();
      const bar = await page.getByRole("navigation").last().boundingBox();
      if (!box || !bar) throw new Error("not drawn");
      return bar.y - (box.y + box.height);
    };
    // The alerts card comes a moment after the page.
    await page.waitForTimeout(800);
    await shot(page, `people-home-480x520-${permission}`);
    expect(await above()).toBeGreaterThanOrEqual(0);
    await expect(page.locator(".push-ask")).toHaveCount(0);
    if (permission === "denied") return;
    // In a taller window the card is offered as before.
    await page.setViewportSize({ width: 480, height: 800 });
    await expect(page.locator("#main .push-ask")).toBeVisible();
  });
}

test("fits a phone without sideways scrolling, tab bar included", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await open(page);
  await expect(page.getByTestId("people-face").first()).toBeVisible();
  await expect(page.getByTestId("bottom-tabs")).toBeVisible();
  const overflow = await page
    .locator("#main")
    .evaluate((main) => main.scrollWidth - main.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});

test("without the flag the current Home stays", async ({ page }) => {
  const loaded: string[] = [];
  page.on("response", async (response) => {
    if (!/\.(js|css)(\?|$)/.test(response.url())) return;
    const text = await response.text().catch(() => "");
    // The home's own class names: neither its code nor its stylesheet may arrive.
    if (text.includes("ph-send-box")) loaded.push(response.url());
  });
  await open(page, USER);
  await expect(page.getByTestId("search-or-ask").first()).toBeVisible();
  await expect(page.locator("[data-people-home]")).toHaveCount(0);
  await page.waitForLoadState("networkidle");
  expect(loaded).toEqual([]);
});

// The web deploys before the API: /me then has no `peopleHome` field at all, the
// new routes do not exist, and the needs-you rows carry no sender or lane.
test("works against an API that does not know the flag", async ({ page }) => {
  test.setTimeout(120_000);
  // Four pages, each built by the dev server on its first visit.
  const SLOW = { timeout: 25_000 };
  expect(USER).not.toHaveProperty("peopleHome");
  const calls: string[] = [];
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith("/api/")) calls.push(`${pathname} ${request.postData() ?? ""}`);
  });
  await open(page, USER);
  await expect(page.getByText("Contract").first()).toBeVisible(SLOW);
  for (const path of ["/email", "/email/e1", "/calendar"]) {
    await page.goto(path);
    await expect(page.getByTestId("search-or-ask").first()).toBeVisible(SLOW);
    await expect(page.locator("[data-people-home]")).toHaveCount(0);
  }
  expect(calls.some((call) => call.startsWith("/api/today/needs-you"))).toBe(true);
  expect(
    calls.filter((call) => /caution|answer-choices|waiting-on|followUpGmailId/.test(call)),
  ).toEqual([]);
  expect(errors).toEqual([]);
});
