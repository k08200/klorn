/**
 * Settings > Display > Glass effect: "default" or "solid". Safari does not pass on the
 * system's wish for less transparency, so the choice is Klorn's own. "solid" puts
 * data-glass="solid" on <html>, which app/liquid.css answers with fills that hide what
 * lies behind. Kept on this device, like the theme.
 */

const KEY = "klorn-glass";

export type GlassEffect = "default" | "solid";

/** Runs in <head>. A browser that cannot blur always gets the solid set. */
export const GLASS_STAMP =
  '(function(){try{var s=window.CSS&&CSS.supports&&(CSS.supports("backdrop-filter","blur(1px)")||CSS.supports("-webkit-backdrop-filter","blur(1px)"));if(!s||localStorage.getItem("klorn-glass")==="solid")document.documentElement.setAttribute("data-glass","solid")}catch(e){}})()';

export function glassEffect(): GlassEffect {
  try {
    return localStorage.getItem(KEY) === "solid" ? "solid" : "default";
  } catch {
    return "default";
  }
}

export function setGlassEffect(effect: GlassEffect): void {
  try {
    if (effect === "solid") localStorage.setItem(KEY, effect);
    else localStorage.removeItem(KEY);
  } catch {
    // Storage is off: it holds until the page is left.
  }
  if (effect === "solid") document.documentElement.setAttribute("data-glass", "solid");
  else document.documentElement.removeAttribute("data-glass");
}
