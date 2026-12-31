/**
 * Server-composed copy for chat mail clean-up cards (PR6) on surfaces that can't
 * render the web card: the Mac app (a line telling the user where to confirm,
 * until its own card ships) and Telegram (the card as plain text, sent without a
 * parse mode, and the outcome of a button press).
 *
 * Mail-derived values (subjects, addresses) are filled in one pass, so text from
 * a mail can never expand into another placeholder.
 */

import { tasteUsedText } from "../billing/taste-words.js";
import type { ShippedLanguage } from "../shipped-languages.js";
import type { ChatConfirmOutcome } from "./chat-mail-confirm.js";
import type { ChatPlanKind, MailActionDraft, MailPlanDraft } from "./chat-mail-plan.js";
import type { ExistingOutcome } from "./sender-blocks.js";

const SAMPLE_LINES = 3;
const TOP_SENDER_LINES = 3;
const SUBJECT_CHARS = 80;
/** An address is at most 320 characters; 20 of them must not pass Telegram's 4096. */
const ADDRESS_CHARS = 80;

type MailKind = Exclude<ChatPlanKind, "block" | "unsubscribe">;

interface Copy {
  appConfirm: string;
  appUndo: string;
  title: Record<ChatPlanKind, string>;
  blockMode: Record<"SPAM" | "TRASH" | "ARCHIVE", string>;
  blockExisting: string;
  blockKeep: string;
  alsoArchive: string;
  needsConfirmation: string;
  accounts: string;
  from: string;
  examples: string;
  starred: string;
  undoable: string;
  notUndoable: string;
  expires: string;
  confirm: string;
  cancel: string;
  cancelled: string;
  started: string;
  done: Record<MailKind, string>;
  notMoved: string;
  blocked: string;
  blockedMoved: string;
  blockedMoving: string;
  blockedNotMoved: string;
  unsubscribed: string;
  undoElsewhere: string;
  refused: Record<string, string>;
  generic: string;
  crashed: string;
}

const COPY = {
  en: {
    appConfirm:
      "Open Klorn on the web to review and confirm this clean-up. Nothing has changed yet.",
    appUndo: "Open Klorn on the web to restore your last clean-up from Recently cleaned.",
    title: {
      trash: "Move {count} mails to Trash?",
      archive: "Archive {count} mails?",
      spam: "Report {count} mails as spam?",
      not_spam: "Move {count} mails to your inbox?",
      block: "Block {value}?",
      unsubscribe: "Unsubscribe from {count} senders?",
    },
    blockMode: {
      SPAM: "Their new mail goes to Spam.",
      TRASH: "Their new mail goes to Trash.",
      ARCHIVE: "Their new mail is archived.",
    },
    blockExisting: "{count} of their mails already in Klorn move too.",
    blockKeep: "Mail you already have stays where it is.",
    alsoArchive: "Their mail in your inbox is archived too.",
    needsConfirmation: "{count} other senders need their own confirm in Klorn.",
    accounts: "Accounts: {list}",
    from: "From: {list}",
    examples: "Examples:",
    starred: "Starred mail isn't included.",
    undoable: "You can restore it from Klorn → Recently cleaned.",
    notUndoable: "Unsubscribing can't be undone.",
    expires: "This card expires in 15 minutes.",
    confirm: "Confirm",
    cancel: "Cancel",
    cancelled: "Cancelled. Nothing changed.",
    started: "Started. Klorn → Recently cleaned shows its progress.",
    done: {
      trash: "{count} moved to Trash.",
      archive: "{count} archived.",
      spam: "{count} reported as spam.",
      not_spam: "{count} moved to your inbox.",
    },
    notMoved: "{count} couldn't be moved.",
    blocked: "Blocked {value}.",
    blockedMoved: "{count} of their mails moved.",
    blockedMoving: "Their existing mail is moving now.",
    blockedNotMoved: "Their existing mail wasn't moved.",
    unsubscribed: "Unsubscribed from {count} of {total} senders.",
    undoElsewhere: "To restore your last clean-up, open Klorn → Recently cleaned.",
    refused: {
      NOT_FOUND: "This card isn't available any more.",
      PLAN_USED: "This card was already used.",
      PLAN_CANCELLED: "This card was cancelled.",
      PLAN_EXPIRED: "This card expired. Ask again.",
      PLAN_MISMATCH: "The mail changed. Ask again.",
      BATCH_RUNNING: "Another clean-up is still running. Try again when it finishes.",
      PUBLIC_DOMAIN: "A public mail domain can't be blocked as a whole. Block the sender instead.",
      OWN_ADDRESS: "You can't block your own address or domain.",
      INVALID_VALUE: "Klorn can't block this sender.",
      TOO_MANY_BLOCKS: "You've reached the limit of 500 blocked senders.",
      UNSUBSCRIBE_FAILED:
        "Some unsubscribe requests may have gone out. Check Klorn → Subscriptions.",
    },
    generic: "That didn't work. Nothing changed.",
    crashed: "Something went wrong. Check Klorn → Recently cleaned before trying again.",
  },
  ko: {
    appConfirm: "웹에서 Klorn을 열어 이 정리를 확인해 주세요. 아직 아무것도 바뀌지 않았습니다.",
    appUndo: "웹에서 Klorn을 열어 최근 정리에서 마지막 정리를 되돌려 주세요.",
    title: {
      trash: "메일 {count}개를 휴지통으로 옮길까요?",
      archive: "메일 {count}개를 보관할까요?",
      spam: "메일 {count}개를 스팸으로 신고할까요?",
      not_spam: "메일 {count}개를 받은편지함으로 옮길까요?",
      block: "{value}을(를) 차단할까요?",
      unsubscribe: "발신자 {count}곳의 수신을 거부할까요?",
    },
    blockMode: {
      SPAM: "앞으로 오는 메일은 스팸으로 갑니다.",
      TRASH: "앞으로 오는 메일은 휴지통으로 갑니다.",
      ARCHIVE: "앞으로 오는 메일은 보관됩니다.",
    },
    blockExisting: "Klorn에 이미 있는 이 발신자의 메일 {count}개도 함께 옮깁니다.",
    blockKeep: "이미 받은 메일은 그대로 둡니다.",
    alsoArchive: "받은편지함에 있는 이 발신자들의 메일도 보관합니다.",
    needsConfirmation: "다른 발신자 {count}곳은 Klorn에서 따로 확인해야 합니다.",
    accounts: "계정: {list}",
    from: "보낸 사람: {list}",
    examples: "예시:",
    starred: "별표 메일은 포함하지 않습니다.",
    undoable: "Klorn → 최근 정리에서 되돌릴 수 있습니다.",
    notUndoable: "수신 거부는 되돌릴 수 없습니다.",
    expires: "이 카드는 15분 뒤 만료됩니다.",
    confirm: "확인",
    cancel: "취소",
    cancelled: "취소했습니다. 아무것도 바뀌지 않았습니다.",
    started: "시작했습니다. Klorn → 최근 정리에서 진행 상황을 볼 수 있습니다.",
    done: {
      trash: "{count}개를 휴지통으로 옮겼습니다.",
      archive: "{count}개를 보관했습니다.",
      spam: "{count}개를 스팸으로 신고했습니다.",
      not_spam: "{count}개를 받은편지함으로 옮겼습니다.",
    },
    notMoved: "{count}개는 옮기지 못했습니다.",
    blocked: "{value}을(를) 차단했습니다.",
    blockedMoved: "이 발신자의 메일 {count}개를 옮겼습니다.",
    blockedMoving: "이 발신자의 기존 메일을 옮기는 중입니다.",
    blockedNotMoved: "이 발신자의 기존 메일은 옮기지 못했습니다.",
    unsubscribed: "발신자 {total}곳 중 {count}곳의 수신을 거부했습니다.",
    undoElsewhere: "마지막 정리를 되돌리려면 Klorn → 최근 정리를 열어 주세요.",
    refused: {
      NOT_FOUND: "이 카드는 더 이상 사용할 수 없습니다.",
      PLAN_USED: "이미 사용한 카드입니다.",
      PLAN_CANCELLED: "취소된 카드입니다.",
      PLAN_EXPIRED: "카드가 만료되었습니다. 다시 요청해 주세요.",
      PLAN_MISMATCH: "메일이 바뀌었습니다. 다시 요청해 주세요.",
      BATCH_RUNNING: "다른 정리가 아직 진행 중입니다. 끝난 뒤 다시 시도해 주세요.",
      PUBLIC_DOMAIN: "공용 메일 도메인 전체는 차단할 수 없습니다. 발신자를 차단해 주세요.",
      OWN_ADDRESS: "내 주소나 도메인은 차단할 수 없습니다.",
      INVALID_VALUE: "Klorn이 이 발신자를 차단할 수 없습니다.",
      TOO_MANY_BLOCKS: "차단 발신자 한도(500개)에 도달했습니다.",
      UNSUBSCRIBE_FAILED:
        "일부 수신 거부 요청이 이미 전송됐을 수 있습니다. Klorn → 구독을 확인해 주세요.",
    },
    generic: "처리하지 못했습니다. 아무것도 바뀌지 않았습니다.",
    crashed: "문제가 생겼습니다. 다시 시도하기 전에 Klorn → 최근 정리를 확인해 주세요.",
  },
  zh: {
    appConfirm: "请在网页版 Klorn 中查看并确认此次清理。目前尚未做任何更改。",
    appUndo: "请在网页版 Klorn 的“最近清理”中恢复上一次清理。",
    title: {
      trash: "将 {count} 封邮件移到废纸篓？",
      archive: "归档 {count} 封邮件？",
      spam: "将 {count} 封邮件举报为垃圾邮件？",
      not_spam: "将 {count} 封邮件移到收件箱？",
      block: "屏蔽 {value}？",
      unsubscribe: "退订 {count} 个发件人？",
    },
    blockMode: {
      SPAM: "其新邮件将进入垃圾邮件。",
      TRASH: "其新邮件将进入废纸篓。",
      ARCHIVE: "其新邮件将被归档。",
    },
    blockExisting: "Klorn 中已有的 {count} 封该发件人邮件也会一并移动。",
    blockKeep: "已收到的邮件保持不变。",
    alsoArchive: "收件箱中这些发件人的邮件也会被归档。",
    needsConfirmation: "另有 {count} 个发件人需要在 Klorn 中单独确认。",
    accounts: "账户：{list}",
    from: "发件人：{list}",
    examples: "示例：",
    starred: "不包括已加星标的邮件。",
    undoable: "可以在 Klorn → 最近清理中恢复。",
    notUndoable: "退订无法撤销。",
    expires: "此卡片将在 15 分钟后过期。",
    confirm: "确认",
    cancel: "取消",
    cancelled: "已取消，未做任何更改。",
    started: "已开始。可在 Klorn → 最近清理中查看进度。",
    done: {
      trash: "已将 {count} 封移到废纸篓。",
      archive: "已归档 {count} 封。",
      spam: "已将 {count} 封举报为垃圾邮件。",
      not_spam: "已将 {count} 封移到收件箱。",
    },
    notMoved: "{count} 封未能移动。",
    blocked: "已屏蔽 {value}。",
    blockedMoved: "已移动该发件人的 {count} 封邮件。",
    blockedMoving: "正在移动该发件人的已有邮件。",
    blockedNotMoved: "该发件人的已有邮件未能移动。",
    unsubscribed: "已退订 {total} 个发件人中的 {count} 个。",
    undoElsewhere: "要恢复上一次清理，请打开 Klorn → 最近清理。",
    refused: {
      NOT_FOUND: "此卡片已不可用。",
      PLAN_USED: "此卡片已被使用。",
      PLAN_CANCELLED: "此卡片已取消。",
      PLAN_EXPIRED: "此卡片已过期，请重新请求。",
      PLAN_MISMATCH: "邮件已发生变化，请重新请求。",
      BATCH_RUNNING: "另一项清理仍在进行中，请在其完成后重试。",
      PUBLIC_DOMAIN: "无法屏蔽整个公共邮箱域名。请改为屏蔽该发件人。",
      OWN_ADDRESS: "无法屏蔽你自己的地址或域名。",
      INVALID_VALUE: "Klorn 无法屏蔽此发件人。",
      TOO_MANY_BLOCKS: "已屏蔽的发件人已达 500 个上限。",
      UNSUBSCRIBE_FAILED: "部分退订请求可能已发出。请查看 Klorn → 订阅。",
    },
    generic: "操作未成功，未做任何更改。",
    crashed: "出现问题。重试前请先查看 Klorn → 最近清理。",
  },
} as const satisfies Record<ShippedLanguage, Copy>;

/** `{name}` placeholders, filled in one pass (a value is never re-scanned). */
function fill(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in values ? String(values[key]) : match,
  );
}

function oneLine(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/**
 * A subject is the sender's text beside Klorn's Confirm button, and Telegram
 * links URLs and domains in plain text: break them so the card never carries a
 * link a sender chose ("https://evil.example" → "evil[.]example").
 */
function defang(text: string): string {
  return text
    .replace(/\b[a-z][a-z0-9+.-]*:\/\//gi, "")
    .replace(/([A-Za-z0-9-])\.(?=[A-Za-z]{2,})/g, "$1[.]");
}

/** For a chat client that can't render the card: where to confirm (or restore). */
export function appCardNotice(language: ShippedLanguage, draft: MailActionDraft): string {
  return draft.type === "undo" ? COPY[language].appUndo : COPY[language].appConfirm;
}

export function telegramButtonLabels(language: ShippedLanguage): {
  confirm: string;
  cancel: string;
} {
  return { confirm: COPY[language].confirm, cancel: COPY[language].cancel };
}

export function telegramUndoText(language: ShippedLanguage): string {
  return COPY[language].undoElsewhere;
}

export function telegramCancelledText(language: ShippedLanguage): string {
  return COPY[language].cancelled;
}

/** A confirm that threw: some of it may have run, so don't say nothing changed. */
export function telegramCrashedText(language: ShippedLanguage): string {
  return COPY[language].crashed;
}

function detailLines(copy: Copy, draft: MailPlanDraft): string[] {
  if (draft.block) {
    return [
      copy.blockMode[draft.block.mode],
      draft.block.applyToExisting && draft.count > 0
        ? fill(copy.blockExisting, { count: draft.count })
        : copy.blockKeep,
    ];
  }
  if (draft.unsubscribe) {
    const senders = draft.unsubscribe.senders.map((s) => `• ${oneLine(s.sender, ADDRESS_CHARS)}`);
    const extra = draft.unsubscribe.needsConfirmation.length;
    return [
      ...senders,
      ...(draft.unsubscribe.alsoArchive ? [copy.alsoArchive] : []),
      ...(extra > 0 ? [fill(copy.needsConfirmation, { count: extra })] : []),
    ];
  }
  const from = draft.topSenders
    .slice(0, TOP_SENDER_LINES)
    .map((s) => `${oneLine(s.address, ADDRESS_CHARS)} (${s.count})`)
    .join(", ");
  const sample = draft.sample
    .slice(0, SAMPLE_LINES)
    .map((m) => `• ${defang(oneLine(m.subject || "—", SUBJECT_CHARS))}`);
  return [
    ...(from ? [fill(copy.from, { list: from })] : []),
    ...(sample.length > 0 ? [copy.examples, ...sample] : []),
    ...(draft.kind === "not_spam" ? [] : [copy.starred]),
  ];
}

/** The card as Telegram plain text (sent with no parse mode). */
export function telegramPlanText(language: ShippedLanguage, draft: MailPlanDraft): string {
  const copy: Copy = COPY[language];
  const title = fill(copy.title[draft.kind], {
    count: draft.count,
    value: oneLine(draft.block?.value ?? "", ADDRESS_CHARS),
  });
  const list = draft.accounts.map((account) => oneLine(account, ADDRESS_CHARS)).join(", ");
  const accounts = list ? [fill(copy.accounts, { list })] : [];
  return [
    title,
    ...accounts,
    ...detailLines(copy, draft),
    "",
    draft.undoable ? copy.undoable : copy.notUndoable,
    copy.expires,
  ].join("\n");
}

function mailDoneText(copy: Copy, kind: MailKind, succeeded: number, failed: number): string {
  const done = fill(copy.done[kind], { count: succeeded });
  return failed > 0 ? `${done} ${fill(copy.notMoved, { count: failed })}` : done;
}

/** What happened to the mail already in Klorn when the block was written. */
function existingLine(copy: Copy, existing: ExistingOutcome | null): string | null {
  if (!existing || existing.status === "NONE") return null;
  if (existing.status === "ERROR" || existing.status === "BUSY" || existing.status === "FAILED") {
    return copy.blockedNotMoved;
  }
  if (existing.status === "RUNNING") return copy.blockedMoving;
  const moved = "succeeded" in existing ? existing.succeeded : 0;
  return moved > 0 ? fill(copy.blockedMoved, { count: moved }) : null;
}

/** What a Telegram Confirm press did, for the follow-up message. */
export function telegramOutcomeText(
  language: ShippedLanguage,
  outcome: ChatConfirmOutcome,
): string {
  const copy: Copy = COPY[language];
  if (!outcome.ok && outcome.code === "WEEKLY_TASTE_USED") return tasteUsedText("bulk", language);
  if (!outcome.ok) return copy.refused[outcome.code] ?? copy.generic;
  if (outcome.status === 202) return copy.started;
  const data = outcome.data;
  if (data.kind === "block") {
    const blocked = fill(copy.blocked, { value: oneLine(data.block.value, ADDRESS_CHARS) });
    const existing = existingLine(copy, data.existing);
    return existing ? `${blocked} ${existing}` : blocked;
  }
  if (data.kind === "unsubscribe") {
    const done = data.result.items.filter((item) => item.status === "done").length;
    return fill(copy.unsubscribed, { count: done, total: data.result.items.length });
  }
  if (data.result.status === "RUNNING") return copy.started;
  return mailDoneText(copy, data.kind, data.result.succeeded, data.result.failed.length);
}
