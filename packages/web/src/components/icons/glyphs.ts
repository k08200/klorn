import { createLucideIcon } from "lucide-react";

/**
 * Klorn's own destination glyphs, on Lucide's 24 grid and through its factory,
 * so <Icon> sizes and colours them like the rest. One colour each
 * (`currentColor`): the hue comes from the control (nav-tone.ts).
 */

/** Home (the /today screen): a solid house. */
export const HomeSolid = createLucideIcon("KlornHome", [
  [
    "path",
    {
      d: "M10.7 2.6a2 2 0 0 1 2.6 0l7.6 6.5A2.6 2.6 0 0 1 21.8 11v8A2.8 2.8 0 0 1 19 21.8h-3.7V16a1.5 1.5 0 0 0-1.5-1.5h-3.6A1.5 1.5 0 0 0 8.7 16v5.8H5A2.8 2.8 0 0 1 2.2 19v-8c0-.75.33-1.45.9-1.9z",
      fill: "currentColor",
      fillRule: "evenodd",
      stroke: "none",
      key: "house",
    },
  ],
]);

/** Assistant: a solid speech bubble with Klorn's K cut out of it. */
export const AssistantBubble = createLucideIcon("KlornAssistant", [
  [
    "path",
    {
      d: "M7.5 2.5h9A5.5 5.5 0 0 1 22 8v5.5a5.5 5.5 0 0 1-5.5 5.5h-3.6l-4.3 3.2A1 1 0 0 1 7 21.4V19a5.5 5.5 0 0 1-5-5.5V8a5.5 5.5 0 0 1 5.5-5.5zM8.1 6L10.5 6L10.5 9.38L13.06 6L16.1 6L12.66 10.51L16.1 15.4L13.06 15.4L10.5 11.83L10.5 15.4L8.1 15.4z",
      fill: "currentColor",
      fillRule: "evenodd",
      stroke: "none",
      key: "bubble",
    },
  ],
]);
