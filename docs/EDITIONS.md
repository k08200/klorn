# Klorn editions

Klorn is open source under AGPLv3. This repository contains the web app, API
and database schema. You can self-host Klorn or use the hosted service at
[klorn.ai](https://klorn.ai).

**They may not behave the same way.** Versions, settings, feature flags and
plan limits can be different. Some plan limits also apply when you self-host.

| | Open source (self-hosted) | Klorn Cloud (hosted) |
|---|---|---|
| Sort mail into five lanes | Yes | Yes |
| Store a hash with each email decision, and check it on the lane board ([#468](https://github.com/k08200/klorn/pull/468)) | Yes | Yes |
| Check a receipt before the agent sends an email ([#480](https://github.com/k08200/klorn/pull/480), [#481](https://github.com/k08200/klorn/pull/481)) | Yes. See the [limits](../SECURITY.md#checks-before-sending) | Yes. See the [limits](../SECURITY.md#checks-before-sending) |
| Use your own Anthropic key | When the paywall is on, you need a paid plan, an eligible team seat or an admin account. You can also set a key for the whole server | When the paywall is on, you need a paid plan, an eligible team seat or an admin account |
| Run the servers and database | You do | Klorn does |
| Google OAuth client | You create your own | Klorn's client, which has completed Google's OAuth verification review |
| Teams: members, invitations, shared availability and limits | In the code, off by default | In the code, off by default. The hosted service can use different settings |
| Billing for team seats | Not finished (on the roadmap) | Not finished (on the roadmap) |

## Self-hosting

New accounts are on the Free plan. Even with the paywall off, automatic replies
and some agent and MCP tools need a paid plan or an admin account. Accounts in
`ADMIN_EMAILS` skip plan limits after their email address is verified. The [README](../README.md#self-hosting) explains the setup and what
to know before you start.

You also need to:

- Create your own Google OAuth client to connect Gmail or Google Calendar. If
  Google hasn't verified your app, users may see a warning. Verification is
  between you and Google.
- Run and monitor your server, and back up its database.

## Hosted service

Sign in at [klorn.ai](https://klorn.ai) with Google or an email address. The
operator can limit new sign-ups. Connecting Gmail and Google Calendar is a
separate step that asks for five permissions.

Google completed its OAuth verification review for Klorn on 2026-10-03, after
an independent CASA Tier 2 assessment by TAC Security (result: In Compliance).
The [security page](https://klorn.ai/security/) explains what the review does
not mean.

The beta has no uptime guarantee. See the
[terms](https://app.klorn.ai/terms). For help, email `k0820086@gmail.com`.

## Pure AGPLv3 — no additional terms

The code in this repository is licensed under AGPL-3.0, with no added
terms. No commercial-use restriction, no
employee-count clause, no "contact us for an enterprise licence" gate.
The `LICENSE` file contains the GNU AGPL v3 text, and GitHub identifies
it as `AGPL-3.0`.

Not every open-source email tool does this. For example, as of 2026-12-01,
[Inbox Zero] adds terms to the AGPL that restrict some commercial uses. They
also require an enterprise license for business use by organizations with five
or more employees, contractors or users. Check its current license for details.

[Inbox Zero]: https://github.com/elie222/inbox-zero/blob/main/LICENSE

### Why AGPL and not MIT

The moat is the doctrine + the implementation discipline, not the
license. AGPL is here so a hosted fork can't strip the source and
re-sell the firewall as a closed SaaS without contributing back.

If you self-host for yourself, AGPL doesn't change anything you do.
If you run a modified Klorn as a service to other users, you owe
those users the source under AGPL §13. That's the line.

Commercial license available for organizations that need to host a
modified Klorn behind a non-AGPL contract — typically: managed Gmail
verification or vendor-supported deployments. Contact: k0820086@gmail.com.

## Roadmap visibility

This file moves with the product. If a capability promoted from "Cloud
roadmap" to "shipped on Cloud + open source", the row updates and the
PR that did it gets linked. If something gets pulled back, we say so.

If Klorn ever introduces a closed-source binary, a closed-source plugin
system, or a "core is open but the useful version is paid" pattern,
that's a doctrine violation and the contributors should call it out.
