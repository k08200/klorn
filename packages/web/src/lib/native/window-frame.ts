/**
 * The Windows app's window frame (apps/desktop-win, chrome.rs): Klorn's own
 * title bar, or Windows'. The shell keeps the choice; this reads and changes it
 * through its bridge. Pinned by packages/api/src/__tests__/web-window-frame.test.ts.
 */

/**
 * Whether Settings offers Klorn's own bar. Off: in 4 of 160 recorded first
 * starts on Windows 11 the bar came late or was not seen, and the cause is not
 * known. Everybody has the Windows title bar until it is.
 */
export const OWN_TITLE_BAR_OFFERED: boolean = false;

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

/** Stores the choice. It shows after Klorn starts again. */
export async function saveOwnTitleBar(own: boolean, scope: object = globalThis): Promise<void> {
  const shell = bridge(scope);
  if (!shell) throw new Error("window frame: no shell to tell");
  await shell.setSettings({ windowChrome: own ? "custom" : "system" });
}
