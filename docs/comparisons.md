# How Klorn compares to other AI email tools

This page covers Klorn and three tools it's often compared with. You can check
how Klorn works in this repository. The notes about other products are brief
summaries of how they describe themselves. They aren't test results and may be
out of date, so check each product's website.

## In short

Klorn's main workflow is narrow: it shows which customers are waiting on a reply
from Gmail today, and keeps a quote request listed until it sees your actual
quote reply in the same Gmail thread. The [README](../README.md) describes this
flow and its one end-to-end check on hosted Klorn
([#1938](https://github.com/k08200/klorn/pull/1938)).

Klorn also sorts mail into five lanes and stores a reason when
it judges an email. If you repeatedly move a sender's mail to `PUSH` or
`QUEUE`, it can learn to do the same. Some features can act for you. The
[README](../README.md#what-klorn-can-send) explains what Klorn can send, and
its limits.

## Comparison

| | **Klorn** | Superhuman | Shortwave | Fyxer |
| --- | --- | --- | --- | --- |
| Main focus | Tracking Gmail customer requests and quote replies that are due today. Also sorts mail into five lanes: `PUSH`, `MEETING`, `QUEUE`, `INFO` and `SILENT` | Fast email client with AI features | Email client with AI search and chat | AI assistant that drafts replies |
| Reasons and learning | Stores a reason when it judges mail. Some screens don't show it. Repeated moves to `PUSH` or `QUEUE` can create a shortcut for that sender | — | — | — |
| Automatic replies | Optional, through rules you create or `AUTO` mode. You don't review each reply. [Checks and limits](../README.md#what-klorn-can-send) | — | — | Drafts for you to review |
| Meetings | Checks proposed times for conflicts and suggests other times, using the calendar data it has. It may not have the sender's calendar | Calendar features | Calendar | — |
| Source and hosting | AGPLv3. You can self-host the web app and API. The Windows app works only with the hosted service | Closed source | Closed source | Closed source |
| AI spending | Daily limits on AI that runs on Klorn's key. If you use your own key, your provider bills you | Subscription | Subscription | Subscription |
| MCP | On hosted Klorn, verified access is read-only and uses an API key on the Pro plan. It can read mail, calendar events and the Today queue of due customer and quote replies ([#1938](https://github.com/k08200/klorn/pull/1938)). It can't send, delete or archive mail. Write tools exist only on self-hosted servers that set `MCP_WRITE_TOOLS_ENABLED`. [More about MCP](../README.md#mcp) | — | — | — |
| Platforms | Web, Mac and Windows beta. [Supported accounts](../README.md#accounts) depend on the server's settings | macOS, iOS, web | Web, mobile | Works with Gmail and Outlook |

"—" means this page doesn't compare that feature. It doesn't mean the product
lacks it.

## Accuracy and privacy

- **Accuracy:** The README includes [results](../README.md#measured-results)
  for synthetic and real mail, including poor ones. The real-mail set is
  small, comes from one inbox and has no `MEETING` labels. Most of its labels
  are from before Klorn had five lanes, so it isn't a measure of current
  accuracy. Run it with `pnpm --filter @klorn/api eval:real`, and the
  synthetic set with `pnpm --filter @klorn/api eval:judge`. Both can make paid
  API calls.
- **Receipts:** A receipt contains a hash of an email's recipient, subject and
  body. It isn't a digital signature, doesn't prove that you saw the email, and
  isn't used or saved for every send. See
  [SECURITY.md](../SECURITY.md#checks-before-sending).
- **Privacy:** You can self-host the web app and API. Depending on your
  settings, AI and notification services may still receive email content. To
  keep AI processing on your own hardware, follow the
  [local LLM instructions](../README.md#local-llm).

## Corrections

If this page doesn't match the code, trust the code. Send corrections to
k0820086@gmail.com.
