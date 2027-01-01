"use client";

import { useEffect, useState } from "react";
import { type GlassEffect, glassEffect, setGlassEffect } from "../lib/glass-effect";
import { useT } from "../lib/i18n";

const CHOICES: readonly GlassEffect[] = ["default", "solid"];

/** Settings, Display: how much of what lies behind the bars shows through. */
export function GlassEffectSetting() {
  const { t } = useT();
  // Read after the first paint: it is kept on the device, which the export cannot know.
  const [effect, setEffect] = useState<GlassEffect>("default");
  useEffect(() => setEffect(glassEffect()), []);
  return (
    <fieldset className="mt-5 border-t border-hairline pt-4">
      <legend className="float-left w-full text-role-body font-semibold text-ink">
        {t("glassEffect.title")}
      </legend>
      <div className="clear-both flex flex-wrap gap-x-6">
        {CHOICES.map((choice) => (
          <label
            key={choice}
            className="flex min-h-11 cursor-pointer items-center gap-2 text-role-body text-ink"
          >
            <input
              type="radio"
              name="glass-effect"
              className="size-5 accent-accent-solid"
              checked={effect === choice}
              onChange={() => {
                setGlassEffect(choice);
                setEffect(choice);
              }}
            />
            {t(`glassEffect.${choice}`)}
          </label>
        ))}
      </div>
      <p className="text-role-label text-ink-2">{t("glassEffect.help")}</p>
    </fieldset>
  );
}
