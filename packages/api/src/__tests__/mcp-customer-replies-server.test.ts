/**
 * list_customer_replies through the real MCP server: ListTools and CallTool as
 * a client sees them. The Today queue (todayCustomerReplies) is mocked so the
 * response is a known value; the gate, the server and the tool's own argument
 * validation and failure mapping are real.
 */

import type { CustomerRepliesResponse } from "@klorn/contract";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const todayCustomerReplies = vi.hoisted(() => vi.fn());
const executeToolCall = vi.hoisted(() => vi.fn());

vi.mock("../db.js", () => {
  const prisma = {};
  return { prisma, db: prisma };
});
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));
vi.mock("../agentcore/chat-engine.js", () => ({
  CHAT_TOOL_NAMES: new Set(["list_emails", "read_email"]),
}));
vi.mock("../agentcore/tool-executor.js", () => ({
  ALL_TOOLS: ["list_emails", "read_email", "mark_read"].map((name) => ({
    type: "function",
    function: { name, description: `${name} desc`, parameters: { type: "object", properties: {} } },
  })),
  executeToolCall,
  isToolAllowedForPlan: vi.fn(() => true),
}));
vi.mock("../mail/today-customer-replies.js", () => ({ todayCustomerReplies }));

import { buildMcpServer } from "../mcp/server.js";

const USER = "user-1";
const TOOL = "list_customer_replies";
const ARGS_ERROR = "Only an optional cursor argument is accepted: a string of 1 to 64 characters.";

const PAGE: CustomerRepliesResponse = {
  replies: [
    {
      emailId: "inbound-db-id",
      threadKey: '[null,"gmail-thread"]',
      from: "Customer <customer@example.com>",
      subject: "Quote",
      reason: "Could you send us a quote by 5pm today?",
      deadline: "5pm today",
      dueAt: "2026-12-08T01:00:00.000Z",
      overdue: true,
      quoteStatus: "awaitingQuote",
      linkedInboxAccountId: null,
    },
  ],
  nextCursor: "page-24",
  gmailCheckIncomplete: false,
};

async function connect(permission: "read" | "read_write" = "read") {
  const server = buildMcpServer(USER, "PRO", { keyId: "key-1", permission });
  const client = new Client({ name: "t", version: "1" });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  return client;
}

const text = (result: Awaited<ReturnType<Client["callTool"]>>) =>
  (result.content as Array<{ text: string }>)[0].text;

beforeEach(() => {
  todayCustomerReplies.mockReset();
  executeToolCall.mockReset();
  todayCustomerReplies.mockResolvedValue(PAGE);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("list_customer_replies in ListTools", () => {
  it("is listed for a read key, after the shared read tools, with readOnlyHint", async () => {
    const client = await connect("read");
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(["list_emails", "read_email", TOOL]);
    const tool = tools.find((t) => t.name === TOOL);
    expect(tool?.annotations).toEqual({ readOnlyHint: true });
    expect(tool?.inputSchema).toMatchObject({
      type: "object",
      properties: { cursor: { type: "string", minLength: 1, maxLength: 64 } },
      additionalProperties: false,
    });
  });

  it("stays a read tool with readOnlyHint for a read_write key with writes on", async () => {
    vi.stubEnv("MCP_WRITE_TOOLS_ENABLED", "true");
    const client = await connect("read_write");
    const tool = (await client.listTools()).tools.find((t) => t.name === TOOL);
    expect(tool?.annotations).toEqual({ readOnlyHint: true });
  });
});

describe("calling list_customer_replies", () => {
  it("answers the Today queue page as is, for the authenticated user, without persisting verification", async () => {
    const client = await connect();
    const result = await client.callTool({ name: TOOL, arguments: {} });

    expect(result).toEqual({ content: [{ type: "text", text: JSON.stringify(PAGE) }] });
    expect(todayCustomerReplies).toHaveBeenCalledTimes(1);
    expect(todayCustomerReplies).toHaveBeenCalledWith(USER, expect.any(Date), undefined, {
      persistVerified: false,
    });
    expect(executeToolCall).not.toHaveBeenCalled();
  });

  it("passes nextCursor back as the page cursor and returns the next page", async () => {
    const last: CustomerRepliesResponse = { ...PAGE, replies: [], nextCursor: null };
    todayCustomerReplies.mockResolvedValueOnce(PAGE).mockResolvedValueOnce(last);
    const client = await connect();

    const first = JSON.parse(text(await client.callTool({ name: TOOL, arguments: {} })));
    expect(first.nextCursor).toBe("page-24");

    const second = await client.callTool({ name: TOOL, arguments: { cursor: first.nextCursor } });
    expect(second.isError).toBeUndefined();
    expect(JSON.parse(text(second))).toEqual({
      replies: [],
      nextCursor: null,
      gmailCheckIncomplete: false,
    });
    expect(todayCustomerReplies).toHaveBeenLastCalledWith(USER, expect.any(Date), "page-24", {
      persistVerified: false,
    });
  });

  it.each<[string, Record<string, unknown>]>([
    ["an empty cursor", { cursor: "" }],
    ["a cursor over 64 characters", { cursor: "x".repeat(65) }],
    ["a non-string cursor", { cursor: 24 }],
    ["a null cursor", { cursor: null }],
    ["a user id argument", { userId: "someone-else" }],
    ["an extra argument next to a valid cursor", { cursor: "page-24", limit: 100 }],
  ])("refuses %s before reading the queue", async (_label, args) => {
    const client = await connect();
    const result = await client.callTool({ name: TOOL, arguments: args });

    expect(result).toEqual({
      content: [
        { type: "text", text: JSON.stringify({ error: ARGS_ERROR, code: "INVALID_ARGUMENT" }) },
      ],
      isError: true,
    });
    expect(todayCustomerReplies).not.toHaveBeenCalled();
  });

  it("accepts a cursor of exactly 64 characters", async () => {
    const cursor = "x".repeat(64);
    const client = await connect();
    const result = await client.callTool({ name: TOOL, arguments: { cursor } });
    expect(result.isError).toBeUndefined();
    expect(todayCustomerReplies).toHaveBeenCalledWith(USER, expect.any(Date), cursor, {
      persistVerified: false,
    });
  });

  it("answers a failure in-band with the classification, never the thrown text", async () => {
    todayCustomerReplies.mockRejectedValueOnce(
      Object.assign(
        new Error("CANARY-quoted mail body postgres://app:s3cret@db.internal:5432/klorn"),
        { status: 503 },
      ),
    );
    const client = await connect();
    const result = await client.callTool({ name: TOOL, arguments: {} });

    const raw = JSON.stringify(result);
    expect(raw).not.toContain("CANARY");
    expect(raw).not.toContain("s3cret");
    expect(result).toEqual({
      content: [
        {
          type: "text",
          text: JSON.stringify({
            error: "Tool failed: provider unavailable",
            code: "PROVIDER_UNAVAILABLE",
          }),
        },
      ],
      isError: true,
    });
  });
});
