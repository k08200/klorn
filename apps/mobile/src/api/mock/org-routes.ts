/** The organization in the mock (routes/orgs.ts): the user owns 한빛, or is a member ("orgMember"). */
import type { OrgInviteWire, OrgMemberWire, OrgViewResponse } from "@klorn/contract";
import { MOCK_ORG_MEMBERS, MOCK_ORG_VIEW } from "./fixtures-hub";

const org = {
  shares: true,
  left: false,
  removed: new Set<string>(),
  /** null until the pending one of the fixture is laid out. */
  invites: null as OrgInviteWire[] | null,
};

export interface MockAnswer {
  status: number;
  body: unknown;
}
const ok = (body: unknown, status = 200): MockAnswer => ({ status, body });
const refuse = (status: number, code: string): MockAnswer => ({
  status,
  body: { error: code, code },
});

export function mockOrgRoute(
  pathname: string,
  method: string,
  body: Record<string, unknown>,
  scenario: string,
  now: number,
): MockAnswer | null {
  const path = pathname.slice("/api/orgs".length);
  const member = scenario === "orgMember";
  const none = org.left || scenario === "empty" || scenario === "noAccounts";
  const inDays = (days: number) => new Date(now + days * 86_400_000).toISOString();
  org.invites ??= [
    { id: "inv-1", email: "sora@hanbit.example", createdAt: inDays(-1), expiresAt: inDays(6) },
  ];
  const members = MOCK_ORG_MEMBERS.members
    .filter((m) => !org.removed.has(m.membershipId))
    .map((m): OrgMemberWire => {
      if (m.isYou) {
        return { ...m, role: member ? "MEMBER" : "OWNER", sharesFreeBusy: org.shares };
      }
      return member && m.membershipId === "mem-minjun" ? { ...m, role: "OWNER" } : m;
    });
  // The server did it, but its answer never arrives.
  const answer = (value: unknown, status = 200) => {
    if (scenario === "orgLost") throw new TypeError("Failed to fetch");
    return ok(value, status);
  };

  if (path === "/current" && method === "GET") {
    if (none || !("me" in MOCK_ORG_VIEW)) return ok({ org: null });
    const { org: team, me } = MOCK_ORG_VIEW;
    return ok({
      org: { ...team, seats: { ...team.seats, used: members.length } },
      me: { ...me, role: member ? "MEMBER" : "OWNER", sharesFreeBusy: org.shares },
    } satisfies OrgViewResponse);
  }
  if (none) return refuse(404, "NOT_IN_ORG");
  if (path === "/current/members" && method === "GET") return ok({ members });
  if (path === "/current/availability-grant" && method === "PUT") {
    org.shares = body.shareFreeBusy === true;
    return answer({ sharesFreeBusy: org.shares });
  }
  if (path === "/current/leave" && method === "POST") {
    if (!member) return refuse(409, "OWNER_MUST_TRANSFER");
    org.left = true;
    return answer({ left: true, orgDeleted: false });
  }
  if (member) return refuse(403, "OWNER_ONLY");
  if (path === "/current/invites") {
    if (method === "GET") return ok({ invites: org.invites });
    const email = String(body.email ?? "").toLowerCase();
    if (members.some((m) => m.email === email)) return refuse(409, "ALREADY_MEMBER");
    const invite = { id: `inv-${email}`, email, createdAt: inDays(0), expiresAt: inDays(7) };
    org.invites = [invite, ...org.invites.filter((i) => i.email !== email)];
    return answer({ invite }, 201);
  }
  const id = decodeURIComponent(path.split("/")[3] ?? "");
  if (path.startsWith("/current/invites/") && method === "DELETE") {
    org.invites = org.invites.filter((i) => i.id !== id);
    return answer({ revoked: true });
  }
  if (path.startsWith("/current/members/") && method === "DELETE") {
    org.removed.add(id);
    return answer({ removed: true });
  }
  return null;
}
