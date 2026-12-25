/**
 * The Windows app's window frame (apps/desktop-win, chrome.rs): Klorn's own
 * title bar, or Windows'. The shell keeps the choice; this reads and changes it
 * through its bridge. Pinned by packages/api/src/__tests__/web-window-frame.test.ts.
 */

interface FrameBridge {
  ownBar?: unknown;
  getSettings?: () => Promise<unknown>;
  setSettings?: (patch: { windowChrome: "custom" | "system" }) => Promise<unknown>;
}

function bridge(scope: object): Required<Omit<FrameBridge, "ownBar">> | null {
  const shell = (scope as { __klornShell?: FrameBridge }).__klornShell;
  // Shells up to 0.4.0 do not say `ownBar`; Windows 10 says false.
  if (shell?.ownBar !== true || !shell.getSettings || !shell.setSettings) return null;
  return { getSettings: shell.getSettings, setSettings: shell.setSettings };
}

/** Whether Klorn's own bar is the choice; null where there is nothing to choose. */
export async function readOwnTitleBar(scope: object = globalThis): Promise<boolean | null> {
  const shell = bridge(scope);
  if (!shell) return null;
  const settings = (await shell.getSettings()) as { windowChrome?: unknown } | null;
  return settings?.windowChrome === "custom";
}

/** Stores the choice. True when it shows only after Klorn starts again. */
export async function saveOwnTitleBar(own: boolean, scope: object = globalThis): Promise<boolean> {
  const shell = bridge(scope);
  if (!shell) throw new Error("window frame: no shell to tell");
  const update = (await shell.setSettings({ windowChrome: own ? "custom" : "system" })) as {
    restartRequired?: unknown;
  } | null;
  return update?.restartRequired === true;
}
