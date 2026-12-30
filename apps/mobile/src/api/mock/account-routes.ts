/** Mock of Settings → Profile and data: routes/auth.ts and routes/core.ts. */
export const MOCK_PASSWORD = "correct-horse";

export const mockAccount: {
  name: string | null;
  log: string[];
  /** Playwright: whether there is a password cannot be read. */
  passwordDown: boolean;
} = { name: null, log: [], passwordDown: false };
if (typeof window !== "undefined") {
  (window as unknown as { __klornAccountMock?: unknown }).__klornAccountMock = mockAccount;
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

export async function mockAccountRoute(
  pathname: string,
  method: string,
  raw: BodyInit | null | undefined,
  scenario: string,
): Promise<Response | null> {
  const body = () => JSON.parse(String(raw ?? "{}")) as Record<string, string>;
  // `profileLost`: the server did it, but its answer never arrives.
  const done = (what: string, answer: unknown) => {
    mockAccount.log.push(what);
    if (scenario === "profileLost") throw new TypeError("Failed to fetch");
    return json(200, answer);
  };
  if (pathname === "/api/auth/me" && method === "PATCH") {
    mockAccount.name = body().name?.trim() ?? null;
    return done("rename", { user: { name: mockAccount.name } });
  }
  if (pathname === "/api/auth/has-password") {
    if (mockAccount.passwordDown) return json(503, { error: "Service unavailable" });
    return json(200, { hasPassword: scenario !== "noPassword" });
  }
  if (pathname === "/api/auth/change-password") {
    if (body().currentPassword !== MOCK_PASSWORD) {
      return json(401, { error: "Current password is incorrect" });
    }
    return done("change-password", { success: true });
  }
  if (pathname === "/api/auth/set-password") return done("set-password", { success: true });
  if (pathname === "/api/user/me/export") {
    if (scenario === "profileLost") throw new TypeError("Failed to fetch");
    return done("export", { contacts: [], notes: [], exportedAt: new Date(0).toISOString() });
  }
  return null;
}
