"use client";

import type { OrgMembersResponse, OrgViewResponse } from "@klorn/contract";
import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "../../lib/api";

const ORG_STALE_MS = 5 * 60 * 1000;

export const ORG_QUERY_KEYS = {
  current: () => ["orgs", "current"] as const,
  members: () => ["orgs", "current", "members"] as const,
};

/**
 * The user's organization for the sidebar (Klorn Teams, TEAMS_ENABLED). Asked
 * for only while the server says Teams is open to this user (`user.teams`):
 * otherwise every /api/orgs route answers 404 and there is nothing to show.
 * Members are read only once an organization exists. Neither read touches a
 * member's mail or calendar (org/privacy.ts): names, roles and whether each
 * shares free/busy.
 */
export function useOrg(enabled: boolean) {
  const current = useQuery({
    queryKey: ORG_QUERY_KEYS.current(),
    queryFn: () => apiFetch<OrgViewResponse>("/api/orgs/current"),
    staleTime: ORG_STALE_MS,
    enabled,
  });
  const view = current.data && "me" in current.data ? current.data : null;
  const members = useQuery({
    queryKey: ORG_QUERY_KEYS.members(),
    queryFn: () => apiFetch<OrgMembersResponse>("/api/orgs/current/members"),
    staleTime: ORG_STALE_MS,
    enabled: enabled && view !== null,
  });
  return {
    /** The organization and the user's membership, or null (none, closed, unknown). */
    view,
    members: members.data?.members ?? null,
    membersLoading: members.isLoading,
    membersFailed: members.isError && !members.data,
    retryMembers: () => void members.refetch(),
  };
}
