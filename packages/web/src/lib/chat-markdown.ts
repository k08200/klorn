/**
 * The assistant chat's Markdown (GFM subset) as a plain tree.
 *
 * The model answers in Markdown: headings, bold, lists, quotes, tables, code
 * fences. This turns that text into data the chat renders with React elements
 * only — never an HTML string — so nothing the model writes can become markup.
 * Links keep a target only when it is http(s) or mailto; any other scheme
 * (javascript:, data:, a relative path) renders as plain text.
 *
 * Pure and React-free so the api vitest suite can pin it.
 */

export type Inline =
  | { t: "text"; v: string }
  | { t: "code"; v: string }
  | { t: "strong"; c: Inline[] }
  | { t: "em"; c: Inline[] }
  | { t: "del"; c: Inline[] }
  /** href null: the target was not a safe scheme; only the text is shown. */
  | { t: "link"; href: string | null; c: Inline[] }
  /**
   * A source citation the reply made (`[S1]`, chat-assistant.md §5.3). The
   * renderer decides: the Assistant panel draws a numbered chip, a view
   * without sources shows the token as written.
   */
  | { t: "cite"; ref: string }
  | { t: "br" };

export type Align = "left" | "center" | "right" | null;

export interface ListItem {
  /** A task list item ("- [x] done"): checked or not; null for a plain item. */
  checked: boolean | null;
  c: Block[];
}

export type Block =
  | { t: "heading"; level: 1 | 2 | 3 | 4 | 5 | 6; c: Inline[] }
  | { t: "para"; c: Inline[] }
  | { t: "code"; lang: string | null; text: string }
  | { t: "quote"; c: Block[] }
  | { t: "list"; ordered: boolean; start: number | null; items: ListItem[] }
  | { t: "table"; align: Align[]; head: Inline[][]; rows: Inline[][][] }
  | { t: "hr" };

const SAFE_PROTOCOLS: ReadonlySet<string> = new Set(["http:", "https:", "mailto:"]);

/**
 * The link target, when it is http(s) or mailto; null for anything else.
 * Control characters and whitespace are dropped first, so "java\nscript:"
 * cannot slip past as a relative path.
 */
export function safeHref(raw: string): string | null {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping them is the point
  const cleaned = raw.replace(/[\u0000-\u001F\u007F\s]+/g, "");
  if (!/^(https?:\/\/|mailto:)/i.test(cleaned)) return null;
  try {
    const url = new URL(cleaned);
    return SAFE_PROTOCOLS.has(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- inline

const ESCAPABLE = /[\\`*_{}[\]()#+\-.!|~<>]/;
const BARE_URL = /^https?:\/\/[^\s<>]+/i;
const AUTOLINK = /^<((?:https?:\/\/|mailto:)[^\s<>]+)>/i;
const WORD = /[\p{L}\p{N}]/u;

const isWord = (ch: string | undefined) => !!ch && WORD.test(ch);

/** Trailing sentence punctuation is not part of a bare URL; nor is an unmatched ")". */
function trimUrl(url: string): string {
  let out = url.replace(/[.,;:!?'"]+$/, "");
  while (out.endsWith(")") && (out.match(/\(/g)?.length ?? 0) < (out.match(/\)/g)?.length ?? 0)) {
    out = out.slice(0, -1).replace(/[.,;:!?'"]+$/, "");
  }
  return out;
}

/** Index of the "]" that closes the "[" at `open`, or -1. */
function closingBracket(src: string, open: number): number {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const ch = src[i];
    if (ch === "\\") {
      i++;
      continue;
    }
    if (ch === "`") {
      const end = src.indexOf("`", i + 1);
      if (end !== -1) i = end;
      continue;
    }
    if (ch === "[") depth++;
    else if (ch === "]" && --depth === 0) return i;
  }
  return -1;
}

/** Index of the ")" that closes the "(" at `open`, or -1. */
function closingParen(src: string, open: number): number {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const ch = src[i];
    if (ch === "\\") {
      i++;
      continue;
    }
    if (ch === "\n") return -1;
    if (ch === "(") depth++;
    else if (ch === ")" && --depth === 0) return i;
  }
  return -1;
}

/** The emphasis run that closes one opened at `from`, or -1. */
function closingDelimiter(src: string, delim: string, from: number): number {
  let i = from;
  while (i < src.length) {
    const at = src.indexOf(delim, i);
    if (at === -1) return -1;
    const before = src[at - 1];
    const after = src[at + delim.length];
    // Not right after whitespace or an escape, and a single "*" is not half of "**".
    const single = delim.length === 1;
    const doubled = single && (after === delim || before === delim);
    const underscoreOk = delim[0] !== "_" || !isWord(after);
    if (at > from && before !== " " && before !== "\\" && !doubled && underscoreOk) return at;
    i = at + delim.length;
  }
  return -1;
}

/** A citation token, not the text of a link (`[S1](…)` stays a link). */
const CITE = /^\[S(\d{1,2})\](?!\()/;

export function parseInline(src: string, inLink = false): Inline[] {
  const out: Inline[] = [];
  let buf = "";
  const flush = () => {
    if (buf) out.push({ t: "text", v: buf });
    buf = "";
  };
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    const rest = src.slice(i);

    if (ch === "\\" && i + 1 < src.length && ESCAPABLE.test(src[i + 1])) {
      buf += src[i + 1];
      i += 2;
      continue;
    }
    if (ch === "\n") {
      flush();
      out.push({ t: "br" });
      i++;
      continue;
    }
    if (ch === "`") {
      const run = /^`+/.exec(rest)?.[0] ?? "`";
      const end = src.indexOf(run, i + run.length);
      if (end !== -1) {
        flush();
        let code = src.slice(i + run.length, end).replace(/\n/g, " ");
        if (/^ .* $/.test(code) && code.trim()) code = code.slice(1, -1);
        out.push({ t: "code", v: code });
        i = end + run.length;
        continue;
      }
      buf += run;
      i += run.length;
      continue;
    }
    if (ch === "[" && !inLink) {
      const cite = CITE.exec(rest);
      if (cite) {
        flush();
        out.push({ t: "cite", ref: `S${Number.parseInt(cite[1], 10)}` });
        i += cite[0].length;
        continue;
      }
      const close = closingBracket(src, i);
      if (close !== -1 && src[close + 1] === "(") {
        const paren = closingParen(src, close + 1);
        if (paren !== -1) {
          flush();
          // Drop an optional link title: [text](url "title").
          const target = src
            .slice(close + 2, paren)
            .trim()
            .replace(/\s+(["']).*\1$/, "")
            .replace(/^<(.*)>$/, "$1");
          out.push({
            t: "link",
            href: safeHref(target),
            c: parseInline(src.slice(i + 1, close), true),
          });
          i = paren + 1;
          continue;
        }
      }
    }
    if (ch === "<" && !inLink) {
      const auto = AUTOLINK.exec(rest);
      if (auto) {
        flush();
        out.push({ t: "link", href: safeHref(auto[1]), c: [{ t: "text", v: auto[1] }] });
        i += auto[0].length;
        continue;
      }
    }
    if ((ch === "h" || ch === "H") && !inLink && !isWord(src[i - 1])) {
      const bare = BARE_URL.exec(rest);
      if (bare) {
        const url = trimUrl(bare[0]);
        const href = safeHref(url);
        if (href) {
          flush();
          out.push({ t: "link", href, c: [{ t: "text", v: url }] });
          i += url.length;
          continue;
        }
      }
    }
    if (ch === "*" || ch === "_" || ch === "~") {
      const double = src[i + 1] === ch;
      const delim = double ? ch + ch : ch;
      const opensWord = ch !== "_" || !isWord(src[i - 1]);
      const next = src[i + delim.length];
      if ((ch !== "~" || double) && opensWord && next && next !== " " && next !== "\n") {
        const end = closingDelimiter(src, delim, i + delim.length);
        if (end !== -1) {
          flush();
          const inner = parseInline(src.slice(i + delim.length, end), inLink);
          out.push(
            ch === "~"
              ? { t: "del", c: inner }
              : double
                ? { t: "strong", c: inner }
                : { t: "em", c: inner },
          );
          i = end + delim.length;
          continue;
        }
      }
      buf += delim;
      i += delim.length;
      continue;
    }
    buf += ch;
    i++;
  }
  flush();
  return out;
}

// ---------------------------------------------------------------- blocks

const FENCE = /^( {0,3})(`{3,}|~{3,})\s*([^\s`]*)[^`]*$/;
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
const HR = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const QUOTE = /^ {0,3}> ?/;
const LIST_ITEM = /^( *)([-*+]|\d{1,9}[.)])(?:([ \t]+)(.*))?$/;
const TABLE_DELIMITER = /^ *\|? *:?-+:? *(?:\| *:?-+:? *)*\|? *$/;

const isBlank = (line: string) => line.trim() === "";
const indentOf = (line: string) => /^ */.exec(line)?.[0].length ?? 0;

interface ItemMatch {
  indent: number;
  ordered: boolean;
  start: number;
  contentIndent: number;
  content: string;
}

function matchItem(line: string): ItemMatch | null {
  const m = LIST_ITEM.exec(line);
  if (!m) return null;
  const marker = m[2];
  const gap = m[3]?.length ?? 1;
  const indent = m[1].length;
  return {
    indent,
    ordered: /\d/.test(marker),
    start: Number.parseInt(marker, 10),
    contentIndent: indent + marker.length + (gap > 4 ? 1 : gap),
    content: (gap > 4 ? " ".repeat(gap - 1) : "") + (m[4] ?? ""),
  };
}

/** Cells of one table row; "\|" is a literal pipe, and a pipe inside `code` does not split. */
function splitRow(line: string): string[] {
  let row = line.trim();
  if (row.startsWith("|")) row = row.slice(1);
  if (row.endsWith("|") && !row.endsWith("\\|")) row = row.slice(0, -1);
  const cells: string[] = [];
  let cell = "";
  let inCode = false;
  for (let i = 0; i < row.length; i++) {
    const ch = row[i];
    if (ch === "\\" && row[i + 1] === "|") {
      cell += "|";
      i++;
    } else if (ch === "`") {
      inCode = !inCode;
      cell += ch;
    } else if (ch === "|" && !inCode) {
      cells.push(cell.trim());
      cell = "";
    } else cell += ch;
  }
  cells.push(cell.trim());
  return cells;
}

function startsTable(lines: string[], i: number): boolean {
  const head = lines[i];
  const delim = lines[i + 1];
  if (!head?.includes("|") || delim === undefined || !TABLE_DELIMITER.test(delim)) return false;
  if (!delim.includes("|") && !head.trim().startsWith("|")) return false;
  return splitRow(head).length === splitRow(delim).length;
}

function startsBlock(lines: string[], i: number): boolean {
  const line = lines[i];
  return (
    FENCE.test(line) ||
    HEADING.test(line) ||
    HR.test(line) ||
    QUOTE.test(line) ||
    startsTable(lines, i) ||
    (() => {
      const item = matchItem(line);
      // An ordered item interrupts a paragraph only from 1 (CommonMark), so
      // "2024. was a year" mid-sentence stays text.
      return !!item && item.content.trim() !== "" && (!item.ordered || item.start === 1);
    })()
  );
}

function parseList(lines: string[], from: number): { block: Block; next: number } {
  const first = matchItem(lines[from]) as ItemMatch;
  const base = first.indent;
  const items: ListItem[] = [];
  let i = from;
  while (i < lines.length) {
    const item = matchItem(lines[i]);
    if (!item || item.ordered !== first.ordered || item.indent < base || item.indent > base + 3) {
      break;
    }
    const body = [item.content];
    i++;
    while (i < lines.length) {
      const line = lines[i];
      if (isBlank(line)) {
        let j = i;
        while (j < lines.length && isBlank(lines[j])) j++;
        if (j < lines.length && indentOf(lines[j]) >= item.contentIndent) {
          for (; i < j; i++) body.push("");
          continue;
        }
        break;
      }
      const indent = indentOf(line);
      // Deeper than this item's marker: its content (a nested list, a
      // continuation), even when the model indents less than CommonMark asks.
      if (indent > base) {
        body.push(line.slice(Math.min(indent, item.contentIndent)));
        i++;
        continue;
      }
      if (matchItem(line) || startsBlock(lines, i)) break;
      // A lazy continuation of the item's paragraph.
      if (!isBlank(body[body.length - 1])) {
        body.push(line.trim());
        i++;
        continue;
      }
      break;
    }
    let checked: boolean | null = null;
    const task = /^\[([ xX])\][ \t]+/.exec(body[0]);
    if (task) {
      checked = task[1] !== " ";
      body[0] = body[0].slice(task[0].length);
    }
    items.push({ checked, c: parseBlockLines(body) });
    // Blank lines between two items of the same list do not end it.
    let j = i;
    while (j < lines.length && isBlank(lines[j])) j++;
    const sibling = j < lines.length ? matchItem(lines[j]) : null;
    if (
      sibling &&
      sibling.ordered === first.ordered &&
      sibling.indent >= base &&
      sibling.indent <= base + 3
    ) {
      i = j;
    } else break;
  }
  return {
    block: { t: "list", ordered: first.ordered, start: first.ordered ? first.start : null, items },
    next: i,
  };
}

function parseBlockLines(lines: string[]): Block[] {
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (isBlank(line)) {
      i++;
      continue;
    }

    const fence = FENCE.exec(line);
    if (fence) {
      const indent = fence[1].length;
      const marker = fence[2];
      const close = new RegExp(
        `^ {0,3}${marker[0] === "`" ? "`" : "~"}{${marker.length},}[ \\t]*$`,
      );
      const body: string[] = [];
      i++;
      while (i < lines.length && !close.test(lines[i])) {
        body.push(lines[i].slice(Math.min(indent, indentOf(lines[i]))));
        i++;
      }
      i++; // the closing fence (or past the end when the model never closed it)
      blocks.push({ t: "code", lang: fence[3] || null, text: body.join("\n") });
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      blocks.push({
        t: "heading",
        level: heading[1].length as 1 | 2 | 3 | 4 | 5 | 6,
        c: parseInline((heading[2] ?? "").trim()),
      });
      i++;
      continue;
    }

    if (HR.test(line)) {
      blocks.push({ t: "hr" });
      i++;
      continue;
    }

    if (QUOTE.test(line)) {
      const body: string[] = [];
      while (i < lines.length && QUOTE.test(lines[i])) {
        body.push(lines[i].replace(QUOTE, ""));
        i++;
      }
      blocks.push({ t: "quote", c: parseBlockLines(body) });
      continue;
    }

    if (startsTable(lines, i)) {
      const head = splitRow(line);
      const align: Align[] = splitRow(lines[i + 1]).map((cell) => {
        const left = cell.startsWith(":");
        const right = cell.endsWith(":");
        return left && right ? "center" : right ? "right" : left ? "left" : null;
      });
      i += 2;
      const rows: Inline[][][] = [];
      while (i < lines.length && !isBlank(lines[i]) && lines[i].includes("|")) {
        const cells = splitRow(lines[i]);
        rows.push(head.map((_, col) => parseInline(cells[col] ?? "")));
        i++;
      }
      blocks.push({ t: "table", align, head: head.map((cell) => parseInline(cell)), rows });
      continue;
    }

    if (matchItem(line)) {
      const { block, next } = parseList(lines, i);
      blocks.push(block);
      i = next;
      continue;
    }

    const para: string[] = [line.trim()];
    i++;
    while (i < lines.length && !isBlank(lines[i]) && !startsBlock(lines, i)) {
      para.push(lines[i].trim());
      i++;
    }
    blocks.push({ t: "para", c: parseInline(para.join("\n")) });
  }
  return blocks;
}

/** The whole message as blocks. */
export function parseMarkdown(src: string): Block[] {
  const lines = src.replace(/\r\n?/g, "\n").replace(/\t/g, "    ").split("\n");
  return parseBlockLines(lines);
}

// ---------------------------------------------------------------- plain text

export function inlineText(nodes: Inline[]): string {
  return nodes
    .map((node) => {
      switch (node.t) {
        case "text":
        case "code":
          return node.v;
        case "br":
          return "\n";
        case "cite":
          // A copied answer reads as prose; the numbers mean nothing off screen.
          return "";
        default:
          return inlineText(node.c);
      }
    })
    .join("");
}

/**
 * What a Copy button puts on the clipboard: the text as the reader sees it,
 * without the Markdown marks — a quoted email draft pastes as the email.
 */
export function blocksText(blocks: Block[]): string {
  return blocks
    .map((block) => {
      switch (block.t) {
        case "heading":
        case "para":
          return inlineText(block.c);
        case "code":
          return block.text;
        case "quote":
          return blocksText(block.c);
        case "hr":
          return "---";
        case "list":
          return block.items
            .map((item, n) => {
              const mark = block.ordered ? `${(block.start ?? 1) + n}. ` : "- ";
              return mark + blocksText(item.c).replace(/\n/g, "\n   ");
            })
            .join("\n");
        default:
          // A table: one line per row, cells tab-separated (pastes into a sheet).
          return [block.head, ...block.rows]
            .map((row) => row.map((cell) => inlineText(cell)).join("\t"))
            .join("\n");
      }
    })
    .join("\n\n");
}
