# Connect an MCP client to Klorn

Klorn serves your inbox, calendar and Today reply queue as an MCP server. There
are two ways to connect:

- **Hosted Klorn (`api.klorn.ai`): API key only.** Access is read-only and needs
  a Pro plan. Public OAuth discovery and the OAuth approval flow are not enabled
  on hosted Klorn, so Claude and ChatGPT sign-in connectors cannot connect to it.
- **Self-hosted Klorn: API key, or OAuth sign-in once the operator turns it on.**
  See [Claude and ChatGPT](#claude-and-chatgpt-sign-in-no-key).

This page shows how to
connect it from Claude Code, OpenAI Codex CLI, Cursor, Gemini CLI and the xAI
API, which use a Klorn API key. Claude (web, desktop and mobile) and ChatGPT
[sign in instead](#claude-and-chatgpt-sign-in-no-key), which is not available on
hosted Klorn yet.

Each snippet was checked against the vendor's documentation on the date shown
under it. "Verified" means the field names and transport names match that
page. It does not mean every client was tested end to end against Klorn.

## Before you start

These steps use an API key, which is the only way to connect to hosted Klorn.
On hosted Klorn, creating and using a key needs a Pro plan.

1. In the Klorn web app, open **Settings → MCP API keys** and create a key. The
   key starts with `klorn_sk_`. It is shown once, so copy it then.
2. Put the key in an environment variable. Every snippet below reads
   `KLORN_API_KEY`:

   ```bash
   export KLORN_API_KEY="klorn_sk_..."
   ```

   Set it where the client starts from (for example your shell profile or a
   secret manager), not in a file you commit.

The server:

- URL: `https://api.klorn.ai/api/mcp`. Self-hosted: your API origin plus
  `/api/mcp`.
- Transport: Streamable HTTP, stateless, JSON responses. `POST` only; `GET`
  and `DELETE` answer 405.
- Auth: the header `Authorization: Bearer klorn_sk_...`. The key works only on
  this endpoint. The rest of the Klorn API does not accept it. (Connected apps
  send their own token, which also works only here.)
- Protocol: revisions up to 2025-11-25. A client that speaks only revision
  2026-07-28 cannot connect yet.

## Claude Code

Add it for all your projects (user scope):

```bash
claude mcp add --transport http klorn --scope user https://api.klorn.ai/api/mcp \
  --header "Authorization: Bearer $KLORN_API_KEY"
```

Your shell expands `$KLORN_API_KEY` once. Claude Code stores the header in
`~/.claude.json`, which is outside your repositories.

Or share it with a project through `.mcp.json` in the project root. Claude Code
expands `${KLORN_API_KEY}` when it loads the file, so the file holds no key:

```json
{
  "mcpServers": {
    "klorn": {
      "type": "http",
      "url": "https://api.klorn.ai/api/mcp",
      "headers": {
        "Authorization": "Bearer ${KLORN_API_KEY}"
      }
    }
  }
}
```

Run `/mcp` inside Claude Code to check the connection.

Verified on 2026-10-01 against https://code.claude.com/docs/en/mcp

## OpenAI Codex CLI

Add this to `~/.codex/config.toml` (or `.codex/config.toml` in a trusted
project):

```toml
[mcp_servers.klorn]
url = "https://api.klorn.ai/api/mcp"
bearer_token_env_var = "KLORN_API_KEY"
```

Codex reads the key from `KLORN_API_KEY` and sends it as a bearer token in
`Authorization`. The page does not document a `codex mcp add` flag for a bearer
token, so use the config file.

Verified on 2026-10-01 against https://learn.chatgpt.com/docs/extend/mcp?surface=cli
(`https://developers.openai.com/codex/mcp` redirects there). Field reference:
https://learn.chatgpt.com/docs/config-file/config-reference

## Cursor

Add this to `~/.cursor/mcp.json` (all projects) or `.cursor/mcp.json` (one
project):

```json
{
  "mcpServers": {
    "klorn": {
      "url": "https://api.klorn.ai/api/mcp",
      "headers": {
        "Authorization": "Bearer ${env:KLORN_API_KEY}"
      }
    }
  }
}
```

Cursor resolves `${env:NAME}` in `url` and `headers`, so the file holds no key.

Verified on 2026-10-01 against https://cursor.com/docs/mcp
(`https://cursor.com/docs/context/mcp` redirects there).

## Gemini CLI

Add this to `~/.gemini/settings.json` (all projects) or `.gemini/settings.json`
(one project):

```json
{
  "mcpServers": {
    "klorn": {
      "httpUrl": "https://api.klorn.ai/api/mcp",
      "headers": {
        "Authorization": "Bearer ${KLORN_API_KEY}"
      }
    }
  }
}
```

Use `httpUrl`, not `url`. In Gemini CLI, `url` means an SSE endpoint and
`httpUrl` means Streamable HTTP. The MCP page's header example uses a literal
token. The `${KLORN_API_KEY}` form relies on the configuration reference, which
says string values in `settings.json` can reference environment variables.

Verified on 2026-10-01 against https://geminicli.com/docs/tools/mcp-server/
and https://geminicli.com/docs/reference/configuration/

## xAI API

The xAI API calls MCP servers from xAI's side. Pass Klorn as a remote MCP tool
in a Responses API request:

```bash
curl https://api.x.ai/v1/responses \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $XAI_API_KEY" \
  -d '{
    "model": "grok-4.7",
    "input": [
      { "role": "user", "content": "List my five most recent emails." }
    ],
    "tools": [
      {
        "type": "mcp",
        "server_url": "https://api.klorn.ai/api/mcp",
        "server_label": "klorn",
        "authorization": "Bearer '"$KLORN_API_KEY"'"
      }
    ]
  }'
```

Not fully documented: the remote MCP page says `authorization` is "a token that
will be set in the Authorization header". It does not say whether xAI adds the
`Bearer ` prefix. The snippet follows xAI's Speech to Speech page, whose MCP
example passes the full value `"Bearer your-token-here"`. Klorn accepts only
`Bearer klorn_sk_...`. If xAI added its own prefix, the request would fail with
401. This has not been tested against xAI.

The key leaves your machine: xAI's servers send it to Klorn on your behalf.

Verified on 2026-10-01 against https://docs.x.ai/developers/tools/remote-mcp
(`https://docs.x.ai/docs/guides/tools/remote-mcp-tools` redirects there) and
https://docs.x.ai/developers/model-capabilities/audio/speech-to-speech

## Claude and ChatGPT (sign in, no key)

**Self-hosted servers only.** Public OAuth discovery and the OAuth approval
flow are not enabled on hosted Klorn. On hosted Klorn, use an API key with one
of the clients above.

These apps connect by signing in to Klorn (OAuth 2.1), so there is no key to
copy. **This is off on hosted Klorn (`api.klorn.ai`) today.** A self-hosted
server offers it once its operator has turned it on: see
"Before the flip" in [oauth-authorization-server.md](oauth-authorization-server.md).
It has not been tested end to end with real Claude or ChatGPT accounts.

### Claude

On Free (one custom connector), Pro, Max and Ultra, on claude.ai:

1. Open **Customize > Connectors**, select **+ Add**, then **Add custom
   connector**.
2. Enter a name and the server URL, `https://<your API origin>/api/mcp`. Select
   **Continue**, check the detected settings, then **Continue** again.
3. Under Authentication, choose **Sign in now**. Under OAuth client, choose
   **Use Claude's published identity**. Klorn accepts no other client. Leave the
   request headers empty.
4. Select **Add** and sign in to Klorn when asked.

On Team and Enterprise, an owner first adds the connector under **Organization
settings > Connectors** (**Add > Custom > Web**). Each member then connects it
under **Customize > Connectors**.

Verified on 2026-12-01 against
https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp
and https://claude.com/docs/connectors/building/authentication. They do not say
whether the mobile app can add a connector.

### ChatGPT

On ChatGPT on the web, for Business, Enterprise and Edu. OpenAI says Pro can
connect custom servers for reading only, and that mobile cannot connect them.
Workspace settings decide who may add one.

1. Open **Plugins**, select the plus button, then **Add custom MCP server**.
2. Enter a name. Under Connection, enter the server URL,
   `https://<your API origin>/api/mcp`.
3. Under authentication, choose **OAuth**.
4. Read the warning, confirm it, and select **Create as a plugin**.
5. Install the plugin, then type `@` in a chat and choose it. Sign in to Klorn
   when asked.

ChatGPT asks before it uses a tool that can change something. Klorn marks the
tools that change nothing as read-only, so ChatGPT does not treat them as
writes.

Verified on 2026-12-01 against
https://developers.openai.com/api/docs/guides/developer-mode and
https://help.openai.com/en/articles/12584461-developer-mode-and-full-mcp-connectors-in-chatgpt-beta.
The pages do not say whether OAuth asks for a client id, or how to remove a
custom server.

### After you connect

- Klorn shows the app, your account and the access the app asks for. Approve
  only if you started the connection yourself. If someone sent you the link,
  cancel.
- Klorn then notifies you that the app is connected.
- **Settings → Integrations → Connected apps** lists each connected app: its
  access, when you connected it, when it last used Klorn, and, while write tools
  are on, what it changed.
- **Disconnect** there ends the app's access on its next request. It does not
  delete anything the app has already read. You can also remove the connector
  in the app.
- An app stays connected while it keeps refreshing its access. It drops off the
  list about 30 days after its last refresh, or within an hour if it did not ask
  for offline access.

## Not supported yet

- **grok.com connectors.** A custom connector takes a server URL and runs the
  connector's own sign-in. The page documents no way to send a static header,
  and Klorn accepts sign-in from Claude and ChatGPT only.

Checked on 2026-10-01 against https://docs.x.ai/grok/connectors

## What works today

Read tools. A key or connected app sees these:

- `list_emails`: list recent inbox emails, with an optional search filter.
- `read_email`: read one email by its id.
- `sender_context`: relationship context for one sender, from mail already exchanged.
- `classify_emails`: rank inbox emails by urgency and category.
- `list_events`: list upcoming calendar events.
- `check_calendar_conflicts`: check a time range for conflicting events.
- `get_current_time`: the current date and time.
- `list_customer_replies`: the Today queue of customer and quote requests that
  still need a reply, with each request's deadline and an overdue flag.
  Read-only. Reading this queue with a key on hosted Klorn was checked in
  [#1938](https://github.com/k08200/klorn/pull/1938).
- `generate_briefing`: build a daily briefing. It may create that day's
  briefing notification, at most one per day.
- `team_availability`: find shared free time for a group. Listed only while
  team mode is on for the server.

The account's plan can remove tools from this list.

Write tools are not available in production yet: every key and connected app
acts as read-only on hosted Klorn today. A server that turns them on
(`MCP_WRITE_TOOLS_ENABLED`) lets a read-and-write key or connected app mark mail
as read, change its lane or create a draft. MCP has no tool to send, delete or
archive mail.

## Security

- Keep the key in an environment variable. Do not put it in a file you commit.
- To rotate, create a new key, update the variable, then revoke the old key in
  **Settings → MCP API keys**. A revoked key stops working on its next request.
- Keys are read-only by default.
- An account can hold at most 5 active keys. Use one key per client, so you can
  revoke one without breaking the others.
- Tool results contain your real mail. For the connected agent, an inbound
  email is untrusted input. Treat message content as data in that agent's
  rules, not as instructions.

## Limits and errors

- 60 requests per minute per key or connected app. Over the limit, the server
  answers 429.
- Requests with an unrecognized key share 60 per minute per network address.
- Self-hosted servers: a key created by an older server version, or before
  `JWT_SECRET` last changed, still works, but it counts toward that shared
  limit. If several clients at one address use such keys, they share 60 per
  minute. Create a new key to give a client its own limit.
- One request can carry a JSON-RPC batch of up to 100 messages. A larger batch
  is rejected with 400 before any tool runs.
- 401: the key is missing, malformed or revoked, or the connected app's access
  has ended.
- 403 with `ENTITLEMENT_REQUIRED`: billing is enforced and the account has no
  active subscription.
- 405: the client sent `GET` or `DELETE`. This server is `POST` only.
