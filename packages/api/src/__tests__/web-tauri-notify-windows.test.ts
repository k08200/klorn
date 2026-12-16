/**
 * The Windows shell's extra windows (Quick Ask, pop-out readers) load the
 * same web app as the main window. Only the main window may banner a frame
 * and record it in the shared ledger (packages/web/src/lib/native/
 * tauri-notify.ts `postsBanners`): a second window must neither post a toast
 * the main window also posts nor swallow one by marking it shown. The toast's
 * kind rides along so the shell can pick its buttons (banner.rs `buttons`).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const tauriInvoke = vi.hoisted(() => vi.fn<(...args: unknown[]) => Promise<unknown>>());

vi.mock("../../../web/src/lib/api", () => ({ apiFetch: vi.fn() }));
vi.mock("../../../web/src/lib/sentry", () => ({ captureClientError: vi.fn() }));
vi.mock("../../../web/src/lib/native/shell", () => ({
  shellKind: () => "tauri",
  tauriInvoke,
}));
vi.mock("../../../web/src/lib/native/desktop-receipts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../web/src/lib/native/desktop-receipts")>()),
  reportDesktopReceipt: vi.fn(),
}));

const ROW = "0b9f6c1e-4a51-4d1e-9c4f-2f7d1f0a9b3c";
const frame = {
  id: ROW,
  alert: "push",
  title: "Urgent email",
  message: "Kim: x",
  mail: { emailId: "mail-1", title: "Kim", body: "Subject" },
};

const scope = globalThis as { __klornShell?: { role: string } };
const banners = () => tauriInvoke.mock.calls.filter((c) => c[0] === "show_banner").map((c) => c[1]);

async function deliver() {
  vi.resetModules();
  const { deliverDesktopAlert } = await import("../../../web/src/lib/native/tauri-notify");
  await deliverDesktopAlert("u1", frame);
}

beforeEach(() => {
  tauriInvoke.mockReset();
  tauriInvoke.mockResolvedValue(true);
});

afterEach(() => {
  delete scope.__klornShell;
});

describe("tauri-notify — one window banners", () => {
  it("the main window posts, with the toast's kind", async () => {
    scope.__klornShell = { role: "main" };
    await deliver();
    expect(banners()).toEqual([
      { title: "Kim", body: "Subject", open: "/email/mail-1", receipt: ROW, kind: "push" },
    ]);
  });

  it("an older shell (no bridge) is the main window", async () => {
    await deliver();
    expect(banners()).toHaveLength(1);
  });

  for (const role of ["quick", "reader"]) {
    it(`the ${role} window posts nothing`, async () => {
      scope.__klornShell = { role };
      await deliver();
      expect(tauriInvoke).not.toHaveBeenCalled();
    });
  }
});
