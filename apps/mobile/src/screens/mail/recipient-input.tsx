/**
 * An address field with suggestions (COMPOSE_V2): comma-separated addresses,
 * and under the one being typed a list from GET /api/email/recipients. ARIA
 * combobox: arrow keys move through the list, Enter picks, Escape closes;
 * a tap picks without the field losing focus. Without `suggest` it is a plain
 * email input.
 */
import { useEffect, useId, useMemo, useState } from "react";
import { useI18n } from "../../i18n/I18nProvider";
import { useRecipientSuggestions } from "./data";

/** The address being typed: whatever follows the last comma or semicolon. */
export function currentToken(value: string): { head: string; token: string } {
  const cut = Math.max(value.lastIndexOf(","), value.lastIndexOf(";"));
  return { head: cut < 0 ? "" : value.slice(0, cut + 1), token: value.slice(cut + 1).trim() };
}

/** `value` with the token being typed replaced by `address`, ready for the next one. */
export function withPicked(value: string, address: string): string {
  const { head } = currentToken(value);
  const kept = head.trimEnd();
  return `${kept ? `${kept} ` : ""}${address}, `;
}

export function RecipientInput({
  id,
  value,
  onChange,
  suggest,
  invalid,
  readOnly,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  suggest: boolean;
  invalid?: boolean;
  readOnly?: boolean;
}) {
  const { t } = useI18n();
  const listId = useId();
  const { token } = currentToken(value);
  const [query, setQuery] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setQuery(token), 200);
    return () => clearTimeout(timer);
  }, [token]);
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [active, setActive] = useState(-1);
  const live = suggest && focused && !readOnly;
  const found = useRecipientSuggestions(query, live);

  const options = useMemo(() => {
    const typed = new Set(
      value
        .split(/[,;]/)
        .map((p) => p.trim().toLowerCase())
        .filter(Boolean),
    );
    return (found.data?.recipients ?? []).filter((r) => !typed.has(r.address.toLowerCase()));
  }, [found.data, value]);
  const open = live && !dismissed && token.length >= 2 && options.length > 0;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new list starts unselected
  useEffect(() => setActive(-1), [found.data]);

  const pick = (address: string) => {
    onChange(withPicked(value, address));
    setActive(-1);
  };
  const optionId = (i: number) => `${listId}-${i}`;

  if (!suggest) {
    return (
      <div className="recipient-input">
        <input
          id={id}
          className="composer__input"
          type="email"
          inputMode="email"
          autoComplete="email"
          multiple
          value={value}
          readOnly={readOnly}
          aria-invalid={invalid || undefined}
          onChange={(e) => onChange(e.target.value)}
        />
      </div>
    );
  }

  return (
    <div className="recipient-input">
      <input
        id={id}
        className="composer__input"
        // Text, not email+multiple: the browser trims the spaces around an
        // email list's commas under the user's cursor.
        type="text"
        inputMode="email"
        autoComplete="off"
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        value={value}
        readOnly={readOnly}
        aria-invalid={invalid || undefined}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={open && active >= 0 ? optionId(active) : undefined}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onChange={(e) => {
          setDismissed(false);
          onChange(e.target.value);
        }}
        onKeyDown={(e) => {
          if (!open) return;
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setActive((i) => (i + 1) % options.length);
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActive((i) => (i <= 0 ? options.length - 1 : i - 1));
          } else if (e.key === "Enter" && active >= 0) {
            e.preventDefault();
            const chosen = options[active];
            if (chosen) pick(chosen.address);
          } else if (e.key === "Escape") {
            e.preventDefault();
            setDismissed(true);
          }
        }}
      />
      <div
        id={listId}
        className="recipient-input__list"
        role="listbox"
        aria-label={t("mail.compose.suggestions")}
        hidden={!open}
      >
        {open
          ? options.map((r, i) => (
              <button
                type="button"
                key={r.address}
                id={optionId(i)}
                role="option"
                aria-selected={i === active}
                // Not a tab stop: the field keeps focus (aria-activedescendant).
                tabIndex={-1}
                className="recipient-input__option"
                // Keeps the focus in the field, so the list does not close first.
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(r.address)}
              >
                {r.name ? <span className="recipient-input__name">{r.name}</span> : null}
                <span className="recipient-input__address">{r.address}</span>
              </button>
            ))
          : null}
      </div>
    </div>
  );
}
