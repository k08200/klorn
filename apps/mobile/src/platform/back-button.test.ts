import { beforeEach, expect, it, vi } from "vitest";

const app = vi.hoisted(() => ({
  press: () => {},
  minimizeApp: vi.fn(async () => {}),
  up: false,
}));
vi.mock("@capacitor/app", () => ({
  App: {
    addListener: async (_: string, press: () => void) => {
      app.press = press;
      return { remove: async () => {} };
    },
    minimizeApp: app.minimizeApp,
  },
}));
vi.mock("./native", () => ({ platformName: () => "android" }));
vi.mock("./covers", () => ({ coverIsUp: () => app.up }));

import { installBackButton } from "./back-button";

beforeEach(() => app.minimizeApp.mockClear());

it("back moves the app", () => {
  const back = vi.fn(() => ({ kind: "closeSheet" }) as const);
  installBackButton(back);
  app.up = false;
  app.press();
  expect(back).toHaveBeenCalledOnce();
  expect(app.minimizeApp).not.toHaveBeenCalled();
});

it("under the lock or the update screen back leaves the app, and moves nothing in it", () => {
  const back = vi.fn(() => ({ kind: "closeSheet" }) as const);
  installBackButton(back);
  app.up = true;
  app.press();
  expect(back).not.toHaveBeenCalled();
  expect(app.minimizeApp).toHaveBeenCalledOnce();
});
