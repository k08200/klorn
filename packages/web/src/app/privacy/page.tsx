import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  // Self-canonical: collapses the ?lp= / ?utm_* / ?ref= variants klorn.ai
  // appends to every app link. See web-app-canonical.test.ts for why.
  alternates: { canonical: "/privacy" },
  title: "Privacy Policy - Klorn",
  description: "How Klorn handles Gmail, Calendar, and account data.",
};

/** A mail that could not be sent (FAILED_SEND_KEPT_ENABLED), in the languages the app speaks. */
const UNSENT_MAIL_KEPT = {
  en: "If a mail you wrote could not be sent, or Klorn could not confirm that it was, Klorn keeps its recipients, subject, text and the names of its files for up to 30 days, so you can send it again or discard it. It is deleted as soon as you do either, and with your data.",
  ko: "작성한 메일을 보내지 못했거나 보냈는지 확인하지 못하면 Klorn은 다시 보내거나 버릴 수 있도록 받는 사람, 제목, 본문, 첨부 파일 이름을 최대 30일 동안 보관합니다. 다시 보내거나 버리면 바로 삭제되며, 데이터를 삭제할 때도 함께 삭제됩니다.",
  zh: "如果您写的邮件未能发送，或 Klorn 无法确认是否已发送，Klorn 会将收件人、主题、正文和附件名称最多保留 30 天，以便您重新发送或丢弃。重新发送或丢弃后会立即删除，删除您的数据时也会一并删除。",
} as const;

/** Kept coupons and bills (COUPON_KEEP_ENABLED, BILL_COMPARE_ENABLED); times: api log-retention.ts. */
const GIFTS_AND_BILLS_KEPT = {
  en: "When a mail gives you a coupon, credit or gift card, or a bill is clearly higher than your last ones, Klorn keeps the sender, what it is worth or the two amounts, and a coupon's code and last day, to show them to you and to remind you before a coupon ends: a bill for 30 days, a coupon for up to a year or, if that is later, until its last day. They are deleted when you delete the mail or report it as spam in Klorn, and with your data; if you had marked one as done, only a one-way fingerprint of the coupon, or the mail's internal id, stays for that time so that it does not come back.",
  ko: "메일로 쿠폰, 적립금, 상품권을 받았거나 청구 금액이 지난번보다 뚜렷하게 많으면 Klorn은 이를 보여 드리고 쿠폰 기한이 끝나기 전에 알려 드리기 위해 보낸 사람, 혜택 금액이나 두 청구 금액, 쿠폰 코드와 마지막 날을 보관합니다. 청구서는 30일, 쿠폰은 최대 1년 또는 마지막 날이 더 늦으면 그날까지 보관합니다. Klorn에서 그 메일을 삭제하거나 스팸으로 신고하면 바로 삭제되며, 데이터를 삭제할 때도 함께 삭제됩니다. 완료로 표시한 항목은 다시 나타나지 않도록 쿠폰을 되돌려 읽을 수 없는 지문이나 메일의 내부 ID만 같은 기간 동안 남습니다.",
  zh: "如果邮件送给您优惠券、余额或礼品卡，或账单明显高于之前几次，Klorn 会保留发件人、优惠价值或两次账单金额，以及优惠码和最后有效日，以便向您展示，并在优惠券到期前提醒您：账单保留 30 天，优惠券最多保留一年，若最后有效日更晚则保留到该日。您在 Klorn 中删除该邮件或将其举报为垃圾邮件时，这些内容会立即删除，删除您的数据时也会一并删除；如果您已将其标记为完成，则在同一期限内只保留优惠券的单向指纹或邮件的内部 ID，以免它再次出现。",
} as const;

/** The checklist (CHECKLIST_ENABLED). */
const CHECKLIST_KEPT = {
  en: "A checklist item keeps its title (which may be the mail's subject), its time and which mail it came from, until you delete it, even if the mail is deleted. It is also deleted with your data.",
  ko: "체크리스트 항목은 제목(메일 제목일 수 있음), 시간, 어느 메일에서 왔는지를 삭제할 때까지 보관하며, 그 메일을 삭제해도 남습니다. 데이터를 삭제할 때도 함께 삭제됩니다.",
  zh: "清单中的事项会保留标题（可能是邮件主题）、时间以及来自哪封邮件，直到您将其删除；即使该邮件已被删除也会保留。删除您的数据时也会一并删除。",
} as const;

const updatedAt = "January 1, 2027";

/** Stable, URL-safe anchor id so the TOC links line up with each section. */
function slug(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

const SECTIONS = [
  "What Klorn Does",
  "Who Can Use Klorn",
  "Data We Collect",
  "Cookies and Local Storage",
  "How We Use Data",
  "Google User Data",
  "Your Rights (GDPR / CCPA)",
  "AI Processing",
  "Mobile App",
  "Retention and Deletion",
  "Security",
  "Contact",
];

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section id={slug(title)} className="scroll-mt-24 space-y-3">
      <h2 className="text-role-title text-ink">{title}</h2>
      <div className="space-y-3 text-role-body leading-7 text-ink-mid">{children}</div>
    </section>
  );
}

function TableOfContents({ sections }: { sections: string[] }) {
  return (
    <nav
      aria-label="On this page"
      className="mt-10 rounded-card border border-line bg-surface-raised p-5"
    >
      <p className="text-role-caption font-medium uppercase tracking-[0.18em] text-ink-mid">
        On this page
      </p>
      <ul className="mt-3 grid gap-2 sm:grid-cols-2">
        {sections.map((title) => (
          <li key={title}>
            <a
              href={`#${slug(title)}`}
              className="inline-flex min-h-11 items-center text-role-body text-ink-mid transition hover:text-accent-deep focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/35 focus-visible:ring-offset-1 focus-visible:ring-offset-white rounded"
            >
              {title}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

export default function PrivacyPage() {
  return (
    <main id="main" className="min-h-screen glass-document text-ink">
      <nav className="mx-auto flex max-w-4xl items-center justify-between px-6 py-5">
        <Link className="glass-logo focus-ring" href="/">
          Klorn
        </Link>
        <div className="flex items-center gap-5 text-role-body text-ink-mid">
          <Link href="/terms" className="transition hover:text-ink">
            Terms
          </Link>
          <Link href="/login" className="transition hover:text-ink">
            Log in
          </Link>
        </div>
      </nav>

      <article className="mx-auto max-w-4xl px-6 py-14">
        <p className="text-role-body font-medium uppercase tracking-[0.18em] text-accent-deep">
          PRIVACY POLICY
        </p>
        <h1 className="mt-4 max-w-3xl text-role-page text-ink">How Klorn handles work data</h1>
        <p className="mt-5 max-w-2xl text-role-body leading-6 text-ink-mid">
          Last updated: {updatedAt}. This policy explains what data Klorn can access, why it needs
          that access, and how you can request deletion.
        </p>

        <TableOfContents sections={SECTIONS} />

        <div className="mt-12 space-y-10">
          <Section title="What Klorn Does">
            <p>
              Klorn is an AI attention firewall for your email. It reviews Gmail and Calendar
              context, sorts incoming messages by whether they need you, summarizes what matters
              into daily briefings, and prepares actions — replies, labels, archiving — that touch
              your mailbox only with your approval, or by a rule you turned on yourself.
            </p>
          </Section>

          <Section title="Who Can Use Klorn">
            <p>
              You must be at least 16 years old to use Klorn. One number rather than one per
              country: 16 is the GDPR&apos;s default where a member state has not lowered it, and it
              is above the other thresholds Klorn would otherwise have to track — 14 under
              Korea&apos;s PIPA, 13 under the US children&apos;s privacy rule.
            </p>
            <p>
              Klorn is a work tool and is not directed at children. Klorn does not knowingly create
              an account for, or keep data about, anyone under 16. If you believe a child has an
              account, write to{" "}
              <a
                className="text-accent-deep hover:text-accent-deeper"
                href="mailto:k0820086@gmail.com"
              >
                k0820086@gmail.com
              </a>{" "}
              and the account and its data will be deleted.
            </p>
          </Section>

          <Section title="Data We Collect">
            <p>When you use Klorn, we may collect or store the following data.</p>
            <ul className="list-disc space-y-2 pl-5">
              <li>Account information such as email address and name.</li>
              <li>
                <strong className="text-ink">Profile photo, if you add one.</strong> You upload it
                yourself in Settings; Klorn never takes a photo from Google, your contacts or
                anywhere else. Your browser cuts it to a small square, and Klorn keeps only that
                square, without the place, time or camera details a photo file can carry. Klorn also
                keeps your choice of who may see it. Photos are for companies on a Klorn team plan:
                nobody, only people in your company&apos;s Klorn organization, or also people at
                other companies on a team plan. The organization&apos;s owner sets the widest choice
                its members have, and until you choose, only people in the organization can see the
                photo. If you leave the organization, or its team plan ends, nobody else sees the
                photo; it stays stored until you remove it or delete your data. The people allowed
                see it beside mail they received from an address you have proven to be yours, and
                only when that mail is verified as coming from it. Klorn does not tell anyone
                whether an address without a visible photo uses Klorn. You can change the choice, or
                replace or remove the photo, at any time.
              </li>
              <li>
                Google OAuth tokens needed to connect Gmail and Calendar and run background sync.
              </li>
              <li>
                If you link a secondary Google account, the same categories of data for that
                account. A calendar-only link grants read-only calendar access; a full inbox link
                grants Gmail access. Each linked account grants Klorn only the scopes shown on its
                own Google consent screen.
              </li>
              <li>
                Gmail metadata and content such as sender, recipients, subject, snippet, body,
                labels, read state, thread ID, AI-generated summaries, and reply-needed signals.
              </li>
              <li>
                Calendar event information such as title, time, attendees, location, and
                description.
              </li>
              <li>
                If meeting counts are turned on for your account (they are off by default), counts
                from your past Google Calendar meetings: timed meetings with no more than 50 people
                on the guest list, on the main calendar of your connected Google account and of each
                Google calendar you link. After each UTC day ends, Klorn takes the meetings that
                ended that day which you organised or had accepted (even tentatively) by then, and
                for each person invited to them who did not decline, keeps their email address with
                how many such meetings there have been, how many had five or fewer people taking
                part, and the UTC day on which the first and the last ended. These counts add up
                over time and are kept until you delete your data. To count each meeting only once,
                Klorn also keeps a one-way fingerprint of it with the UTC day it ended; it is
                removed about a month after the meeting while counting stays on, and deleted with
                your data. Neither stores an attendee list, a meeting title, or a start or end time.
                Klorn uses the counts only to classify mail from that person (for example, someone
                you have met is not treated as a first-time contact) and to measure that
                classification, so a sender&apos;s counts may be saved with the record of how their
                email was classified.
              </li>
              <li>
                Product data you create in Klorn, including tasks, reminders, notes, commitments,
                approved actions, feedback, notifications, and chat messages.
              </li>
              <li>
                If you connect a Naver mailbox over IMAP: the mailbox address and the Naver
                &ldquo;외부 메일 가져오기&rdquo; app password, plus the same categories of mail data
                as above for that mailbox. That app password is not your Naver account password, and
                it is encrypted at rest (AES-256-GCM) — never stored in plaintext.
              </li>
              <li>
                If you connect an iCloud mailbox over IMAP: the mailbox address and the app-specific
                password you made for Klorn, plus the same categories of mail data as above for that
                mailbox. It is not your Apple Account password, and it is encrypted at rest in the
                same way.
              </li>
              <li>
                If you connect an Outlook account: you sign in at Microsoft, and Klorn never sees
                that password. Klorn stores the account address and the access tokens Microsoft
                issues, encrypted at rest, plus the same categories of mail data as above for that
                mailbox, and, if you connect its calendar, the same calendar data.
              </li>
              <li>
                If you link Telegram: the id of your Telegram chat. From then on the notices you
                receive there, and what you ask and are answered there, pass through Telegram&apos;s
                servers and can include mail content such as a sender, a subject or a summary.
                Nothing goes to Telegram before you link it, and you can disconnect it in Settings
                at any time.
              </li>
              <li>
                If you use the Klorn mobile app: the push token your device issues when you allow
                notifications, the device platform (iOS or Android), and, if you subscribe in the
                app, the store&apos;s record of that subscription.
              </li>
              <li>Usage, token, error, and delivery logs needed to operate and improve Klorn.</li>
              <li>
                A request log on Klorn&apos;s API server: for each request, the time, the path
                without its query, and the network address it came from. It is used to operate and
                protect the service, and holds no mail.
              </li>
              <li>
                For each clean-up action you take in Klorn (delete, archive, report spam or not
                spam): which messages, by their mail provider&apos;s message id and account, the
                action, when, its outcome, and the lane each message had; for a clean-up you
                describe with filters, also those filters (for example a sender address or domain)
                and the messages they matched. No message content. It is kept at most 30 days, so
                you can undo the action and so Klorn&apos;s spam-folder check does not bring the
                mail you cleaned up back into your lists, then deleted.
              </li>
              <li>
                <strong className="text-ink">Auto-delete.</strong> It is off until you turn it on in
                Settings. While it is on, Klorn moves promotional mail, or sign-in code mail about
                10 minutes after it arrives, to your mailbox&apos;s Trash without asking each time.
                Mail from before you turned it on is never moved. For each move it keeps the reason,
                the sender and the subject for at most 30 days, so you can see and restore it. To
                tell a shop&apos;s sale from mail you may want, it sends a sender&apos;s address and
                a few subjects, never a body, to the AI provider, and stores the topic it found and
                your choice to keep or delete that sender with your account. You can turn it off at
                any time.
              </li>
              <li>
                For each email Klorn classifies, when you first opened it or marked it read, replied
                to it, archived or deleted it, dismissed, snoozed or starred it, or unsubscribed
                from its sender in Klorn. If you reply to it or move it out of your inbox in Gmail
                itself, Klorn&apos;s mail sync also records when that happened (for a move, when
                sync noticed it), kept separate from what you do in Klorn. Only the time of each is
                recorded, with no message content. These times are used only to measure how well
                Klorn&apos;s lane choices match what you do with your mail; they are stored with
                your account and deleted with your data.
              </li>
              <li>
                <strong className="text-ink">Customer request records.</strong> When Klorn reads a
                message automatically to see whether a customer is asking for a price, it can keep
                what it concluded: the message&apos;s internal id, yes or no, and a position in its
                text. When a customer&apos;s request leaves your Today list, or you put it back,
                Klorn can keep the message&apos;s internal id, the reason and the time. Neither
                holds message content, a sender or a subject. They are stored with your account,
                deleted after 100 days, and deleted with your data.
              </li>
            </ul>
          </Section>

          <Section title="Cookies and Local Storage">
            <p>
              <strong>Klorn sets no cookies.</strong> The Klorn web app and this website write no
              cookies, and the Klorn API sets none on any response. Klorn runs no advertising, no
              tracking pixels and no third-party analytics, so nothing here follows you from Klorn
              to other sites — which is also why Klorn shows you no cookie consent banner: there is
              nothing to consent to.
            </p>
            <p>
              Some pages do load code from a third party, each only where it is needed, and none of
              it is an analytics or advertising service. Paddle, Klorn&apos;s payment provider,
              loads its checkout overlay on the billing page so you can pay without leaving Klorn;
              what Paddle stores in your browser is covered by Paddle&apos;s own privacy policy. If
              you use the Google Drive file picker, Google&apos;s picker loads on the page you open
              it from. Klorn&apos;s own usage counts — that the app was opened, that a queued item
              was actioned, that a notification was opened or muted — are sent to Klorn&apos;s own
              API and recorded against your account; they do not go to an analytics company.
            </p>
            <p>
              Klorn does use your browser&apos;s own local storage and session storage. This is data
              kept on your device, readable only by Klorn&apos;s own pages and never by another
              site. Most of it never leaves your browser; where a value is sent to Klorn, it says so
              below. You can erase all of it at any time by clearing site data for the Klorn domains
              in your browser, and anything in session storage is discarded as soon as you close the
              tab. These are what it is used for.
            </p>
            <ul className="list-disc space-y-2 pl-5">
              <li>
                <strong>Keeping you signed in.</strong> Your session token is held in local storage
                and sent with each request to the Klorn API. It identifies your account, contains
                your email address, and expires 7 days after it is issued. Signing out deletes it.
              </li>
              <li>
                <strong>Protecting the sign-in itself.</strong> Short-lived, single-use values that
                tie a sign-in or an account link back to the browser that started it, so that
                another site cannot complete it on your behalf. They are deleted as soon as they are
                used, and expire within 5 to 15 minutes regardless.
              </li>
              <li>
                <strong>Remembering how you set things up</strong> — light or dark theme, app
                language, time zone, whether a panel is expanded, and the language you chose on the
                marketing site.
              </li>
              <li>
                <strong>Not losing your place.</strong> Which lane, mailbox and filter your mail
                list was showing, how far you had scrolled, the last message you opened, and where
                you had got to in first-run setup. This can include text you typed into mail search;
                it is held in session storage only, so it is gone when the tab closes. Message
                bodies, subjects and draft replies are never written to browser storage.
              </li>
              <li>
                <strong>Not showing you a notice you already dismissed</strong> — the app install
                prompt, the push-notification banner, onboarding hints and the product survey card.
              </li>
              <li>
                <strong>Push notifications.</strong> A random identifier for this browser, so that a
                reissued push subscription replaces your old one instead of adding a duplicate. It
                is a random value and is not derived from you or from your device.
              </li>
              <li>
                <strong>Knowing how you found Klorn.</strong> On your first visit, the campaign
                parameters in the link you arrived through, the hostname of the site that referred
                you, and the page you landed on, capped at 300 characters. It is sent to Klorn each
                time you start a sign-in, and is saved against an account only when that account is
                first created. The stored copy is kept until you clear site data.
              </li>
              <li>
                <strong>The public playground.</strong> The playground at{" "}
                <Link className="text-accent-deep hover:text-accent-deeper" href="/playground">
                  /playground
                </Link>{" "}
                needs no account. When you sort a sample there, the text you entered and your
                browser&apos;s time zone are sent to the Klorn API. It passes the text to Anthropic,
                the AI provider the playground uses, and the time zone too where the sort needs the
                time. Klorn does not save that text to its database, and does not write the subject
                or body to its logs. To limit how often the free try can be used, the API counts
                tries per network address in memory for the day. Klorn also stores daily totals of
                playground tries and how they ended, without the text, the network address or the
                time of a single try. If you use your own AI provider key instead, the key and the
                text, and the time zone where the sort needs the time, go through the Klorn API to
                the provider you chose — Anthropic, Google or OpenAI — and are covered by its terms.
                That key stays on the open page only, or in your browser&apos;s local storage if you
                ask it to be remembered. Klorn does not write the key to its database, and strips it
                from its logs and from its crash reports before either leaves the server. Emptying
                the key field removes it from your browser, as does signing out or clearing site
                data.
              </li>
              <li>
                <strong>Small internal bookkeeping.</strong> A few values that keep the interface
                consistent between page loads: which sign-in methods the server offers, which home
                screen your account uses, a once-per-tab marker so a usage count is not sent twice,
                and the ids of desktop alerts already shown. Klorn&apos;s offline cache (a service
                worker) also keeps copies of the app&apos;s own files and of the address used to
                refresh a push subscription — never of your mail.
              </li>
            </ul>
            <p>
              Deleting your account clears Klorn&apos;s local storage in the browser you delete it
              from. Signing out clears the session token, any playground key and the mail view you
              were in, but deliberately leaves your preferences and dismissed notices in place, so
              that signing back in looks the way you left it.
            </p>
          </Section>

          <Section title="How We Use Data">
            <p>Klorn uses data only to provide and improve the product. Examples include:</p>
            <ul className="list-disc space-y-2 pl-5">
              <li>Syncing Gmail and Calendar after you connect Google.</li>
              <li>Creating morning briefings and finding messages or meetings that need review.</li>
              <li>Preparing approval proposals, reminders, tasks, and notifications.</li>
              <li>Measuring whether Klorn suggestions are useful.</li>
              <li>Debugging reliability issues, preventing abuse, and protecting the service.</li>
            </ul>
          </Section>

          <Section title="Google User Data">
            <p>
              Klorn requests Gmail and Calendar permissions to read work context, identify important
              messages, understand calendar context, and prepare actions for your approval.
            </p>
            <p>
              Klorn does not sell Google user data, use it for advertising, or transfer it to
              unrelated third parties. Google user data is used only to provide or improve the Klorn
              features you see.
            </p>
            <p>
              Email sending is treated as a sensitive action. Mail Klorn sends waits for your
              approval, unless you turn on automatic replies (Auto mode or an auto-reply rule):
              those replies are sent without asking each time.
            </p>
            <p>
              <strong className="text-ink">Limited Use disclosure.</strong> Klorn's use and transfer
              to any other app of information received from Google APIs will adhere to{" "}
              <a
                className="text-accent-deep hover:text-accent-deeper"
                href="https://developers.google.com/terms/api-services-user-data-policy"
                target="_blank"
                rel="noreferrer"
              >
                Google API Services User Data Policy
              </a>
              , including the Limited Use requirements. Specifically: Klorn does not transfer Google
              user data to third parties except as necessary to provide or improve user-facing
              features, comply with applicable law, or as part of a merger or acquisition; Klorn
              does not use Google user data for serving ads; Klorn does not allow humans to read
              Google user data unless we obtain affirmative agreement from the user, it is necessary
              for security purposes, to comply with applicable law, or the data is aggregated and
              used for internal operations in accordance with the Limited Use requirements; and
              Klorn does not use Google user data to develop, improve, or train generalized or
              non-personalized AI and/or ML models. Any AI processing of Google user data is
              performed only to provide the user-facing features you request, on a per-message
              basis, and is not used to train the AI providers' models.
            </p>
            <p>
              <strong className="text-ink">Scopes Klorn requests and why.</strong>
            </p>
            <ul className="list-disc space-y-2 pl-5">
              <li>
                <code className="text-ink">gmail.readonly</code> — read message metadata and bodies
                to classify priority, detect reply-needed signals, extract commitments and
                deadlines, and prepare daily briefings.
              </li>
              <li>
                <code className="text-ink">gmail.modify</code> — toggle read/star labels, archive,
                move messages to trash (reversible), report spam (move a message to the spam folder,
                reversible) and, if you set rules to block senders, move mail from the senders you
                block out of your inbox, on commands you initiate or approve, or by auto-delete if
                you turned it on. Klorn never deletes a message permanently.
              </li>
              <li>
                <code className="text-ink">gmail.send</code> — send a reply only after you
                explicitly approve it. Every send is verified against a receipt of the exact content
                you approved.
              </li>
              <li>
                <code className="text-ink">calendar.events</code> — read upcoming events to surface
                meetings, link commitment due dates, and prepare meeting context, and, if meeting
                counts are on for your account, read the invitee lists of your meetings from the
                past 30 days to count how often you met each person. Edits require user approval.
              </li>
              <li>
                <code className="text-ink">calendar.readonly</code> — check availability across all
                your calendars to detect scheduling conflicts, and, if meeting counts are on for
                your account, read the invitee lists of a linked Google calendar&apos;s meetings
                from the past 30 days to count how often you met each person. When you link a
                secondary Google account for calendar visibility, this read-only scope is the only
                calendar access requested for it.
              </li>
              <li>
                <code className="text-ink">openid</code>,{" "}
                <code className="text-ink">userinfo.email</code>,{" "}
                <code className="text-ink">userinfo.profile</code> — sign you in and show which
                Google account is connected.
              </li>
            </ul>
          </Section>

          <Section title="Your Rights (GDPR / CCPA)">
            <p>
              Depending on where you live, you may have rights to access, correct, export, or delete
              the personal data Klorn holds about you, and to object to or restrict certain
              processing. To exercise any of these rights, contact{" "}
              <a
                className="text-accent-deep hover:text-accent-deeper"
                href="mailto:k0820086@gmail.com"
              >
                k0820086@gmail.com
              </a>
              . We respond within a reasonable time after verifying your identity. You may also
              revoke Klorn's Google access at any time from your{" "}
              <a
                className="text-accent-deep hover:text-accent-deeper"
                href="https://myaccount.google.com/permissions"
                target="_blank"
                rel="noreferrer"
              >
                Google account permissions
              </a>
              .
            </p>
          </Section>

          <Section title="AI Processing">
            <p>
              Klorn may send relevant work context such as email snippets, bodies, calendar details,
              tasks, and notes to AI model providers for summarization, classification, drafting,
              and prioritization. We send only the context needed for the feature you are using.
              This processing happens per request to produce the result you asked for; your Google
              user data is never used to develop, improve, or train generalized or non-personalized
              AI or ML models, and we configure our AI providers under API terms that do not train
              their models on the data we send.
            </p>
            <p>
              Klorn&apos;s server-side AI providers are Anthropic (Claude API) and Google (Gemini
              API), both used under API terms that exclude training on submitted data. Anthropic
              deletes API inputs and outputs within 30 days by default, longer only for content its
              usage-policy enforcement flags. If you bring your own API key or point a self-hosted
              Klorn at your own OpenAI-compatible endpoint, that provider is used only for your own
              requests.
            </p>
            <p>
              If mail states (For you, Waiting, To read, Done) are turned on for your account, the
              mail you send in a conversation that is still open, or that starts one, is read by the
              AI provider too, to see whether the matter is finished or who has to answer next. The
              text of the mail you sent is not stored for this. Klorn keeps only the state of the
              conversation and a few words on what is still open in it, which are included in your
              data export and deleted with your data.
            </p>
          </Section>

          <Section title="Mobile App">
            <p>
              The Klorn apps for iPhone, iPad and Android phones and tablets use the same account
              and the same data as the web app. On top of that:
            </p>
            <ul className="list-disc space-y-2 pl-5">
              <li>
                <strong className="text-ink">Sign-in.</strong> Your session token is kept in the
                device&apos;s secure storage (the iOS Keychain or the Android Keystore) and is
                removed when you sign out.
              </li>
              <li>
                <strong className="text-ink">On-device cache.</strong> So the app opens instantly
                and works offline, the most recent screens you loaded — which can include mail
                senders, subjects, previews and calendar events — are cached in the app&apos;s
                private storage on the device for up to 24 hours, encrypted (AES-256) with a key
                that stays in this device&apos;s Keychain or Keystore and is never included in a
                backup or moved to a new phone — so a backup or a copied file cannot be read.
                Signing out deletes the cache and its key; uninstalling the app deletes the cache.
              </li>
              <li>
                <strong className="text-ink">Notifications.</strong> If you allow notifications,
                your device&apos;s push token is stored with your account. Notifications are
                delivered through Google Firebase Cloud Messaging and Apple Push Notification
                service, which receive the notification&apos;s title and text (this can include a
                sender&apos;s name and a subject line) and the ids the app needs to open the right
                message. They never receive your mailbox. You can turn notifications off in Klorn or
                in your device settings at any time.
              </li>
              <li>
                <strong className="text-ink">Subscriptions bought in the app.</strong> Purchases
                made in the app are processed by the App Store or Google Play under their own terms;
                Klorn never sees your card. RevenueCat, our subscription-management provider,
                receives the store&apos;s purchase record and your Klorn account id so your plan is
                applied to your account — never mail content. Manage or cancel the subscription in
                your App Store or Google Play account settings.
              </li>
              <li>
                <strong className="text-ink">Voice input.</strong> If you dictate to the assistant,
                your device&apos;s own speech recognizer (Apple or Google) handles the audio; Klorn
                receives only the resulting text.
              </li>
              <li>
                The app contains no advertising and no third-party analytics or tracking SDKs.
              </li>
            </ul>
          </Section>

          <Section title="Retention and Deletion">
            <p>
              We retain account and workspace data while your account is active. You can export your
              data or delete it at any time.
            </p>
            <ul className="list-disc space-y-2 pl-5">
              <li>
                <strong className="text-ink">Self-service deletion.</strong> You can delete your
                account and all associated data from Settings at any time. Deletion takes effect
                immediately: all Google-derived data — messages, summaries, calendar events, and
                OAuth tokens — is permanently removed from Klorn&apos;s database in the same
                operation.
              </li>
              <li>
                <strong className="text-ink">Access at Google.</strong> Deleting your data or
                account, or disconnecting a Google account in Klorn, also asks Google to revoke
                Klorn&apos;s access to that Google account, unless it is still connected elsewhere
                in Klorn (to your account or another one) or Klorn cannot confirm that it is not.
                The request is best effort: if it fails, or Google does not answer, access stays
                until you remove Klorn in your Google account settings.
              </li>
              <li>
                <strong className="text-ink">Export and workspace reset.</strong> Settings also
                offers a full data export and a workspace reset that deletes all synced and derived
                data while keeping your account.
              </li>
              <li>
                <strong className="text-ink">Backups.</strong> An encrypted copy of the database is
                taken every night, only to restore Klorn after a failure, and expires 14 days after
                it was taken. Data you delete leaves the database at once, and leaves the backups as
                the copies that hold it expire.
              </li>
              <li>
                <strong className="text-ink">Mail that could not be sent.</strong>{" "}
                {UNSENT_MAIL_KEPT.en}
                <span lang="ko" className="mt-2 block">
                  {UNSENT_MAIL_KEPT.ko}
                </span>
                <span lang="zh" className="mt-2 block">
                  {UNSENT_MAIL_KEPT.zh}
                </span>
              </li>
              <li>
                <strong className="text-ink">Coupons and higher bills.</strong>{" "}
                {GIFTS_AND_BILLS_KEPT.en}
                <span lang="ko" className="mt-2 block">
                  {GIFTS_AND_BILLS_KEPT.ko}
                </span>
                <span lang="zh" className="mt-2 block">
                  {GIFTS_AND_BILLS_KEPT.zh}
                </span>
              </li>
              <li>
                <strong className="text-ink">Your checklist.</strong> {CHECKLIST_KEPT.en}
                <span lang="ko" className="mt-2 block">
                  {CHECKLIST_KEPT.ko}
                </span>
                <span lang="zh" className="mt-2 block">
                  {CHECKLIST_KEPT.zh}
                </span>
              </li>
              <li>
                <strong className="text-ink">Operational logs.</strong> Logs are deleted
                automatically on a fixed schedule: agent, email-processing, and
                notification-delivery logs after 90 days; push rate-limit records after 30 days;
                billing webhook records after 90 days; customer request records after 100 days;
                aggregate AI usage accounting after 180 days.
              </li>
            </ul>
            <p>
              To request deletion by email instead, contact{" "}
              <a
                className="text-accent-deep hover:text-accent-deeper"
                href="mailto:k0820086@gmail.com"
              >
                k0820086@gmail.com
              </a>
              . Deleting Klorn data does not delete messages or events from your Google account
              unless you explicitly approve that action inside Klorn.
            </p>
          </Section>

          <Section title="Security">
            <p>
              Klorn uses access controls, authentication, and operational safeguards to protect user
              data. Google OAuth tokens are encrypted at rest using AES-256-GCM. All data access is
              scoped to your account, transport is TLS-encrypted, and your Google user data is
              stored only in Klorn&apos;s own database and its encrypted backups — it is not shared
              with analytics or advertising services. Klorn&apos;s infrastructure sub-processors are
              Oracle Cloud (API hosting, Tokyo, ap-tokyo-1), Render (the previous API host in
              Singapore, which still answers requests sent to its old address until it is retired),
              Cloudflare (web application hosting: Cloudflare Pages, static hosting and CDN for
              app.klorn.ai), Supabase (managed Postgres database, hosted in Seoul, ap-northeast-2),
              and GitHub (storage of the nightly database backups: the database is copied to a
              temporary GitHub runner, encrypted there, and only the encrypted file is kept; the key
              to read it is never stored on GitHub) and Sentry (error reporting: when something
              fails, a report that can include the failing request's context is sent there so it can
              be diagnosed); they store and transmit data solely to operate Klorn. Paddle acts as
              merchant of record for paid subscriptions and receives only billing details — never
              mail content. Resend delivers Klorn&apos;s own outgoing email (address verification,
              password reset, invitations, and the daily digest where it is enabled) and therefore
              receives your address and the contents of those messages. Because the digest lists who
              your filed mail came from, those sender addresses pass through Resend; the messages
              themselves never do. Apple (APNs) and Google (Firebase Cloud Messaging) deliver push
              notifications to devices you register. RevenueCat manages subscriptions bought in the
              mobile app and receives only purchase records and your Klorn account id.
            </p>
            <p>
              Avoid connecting accounts that contain information you are not comfortable using with
              an AI email service.
            </p>
          </Section>

          <Section title="Contact">
            <p>
              For questions, deletion requests, or security concerns, contact{" "}
              <a
                className="text-accent-deep hover:text-accent-deeper"
                href="mailto:k0820086@gmail.com"
              >
                k0820086@gmail.com
              </a>
              .
            </p>
          </Section>
        </div>
      </article>
    </main>
  );
}
