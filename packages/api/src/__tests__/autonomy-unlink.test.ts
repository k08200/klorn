/**
 * Unlinking an inbox revokes its approvals first, strictly (epic #1844): a
 * failure stops the unlink, so an approval can never outlive its inbox and
 * revive when the same account is reconnected as primary.
 */

import { describe, expect, it, vi } from "vitest";

const revokeInboxGrants = vi.hoisted(() => vi.fn());
vi.mock("../agentcore/autonomy-grants.js", () => ({ revokeInboxGrants }));

import { revokeGrantsBeforeUnlink } from "../agentcore/autonomy-unlink.js";

describe("revokeGrantsBeforeUnlink", () => {
  it("revokes the approvals on the inboxes being unlinked", async () => {
    revokeInboxGrants.mockResolvedValue(2);
    await revokeGrantsBeforeUnlink("u1", ["primary"]);
    expect(revokeInboxGrants).toHaveBeenCalledWith("u1", ["primary"]);
  });

  it("lets a failure through, so the caller does not unlink", async () => {
    revokeInboxGrants.mockRejectedValue(new Error("db down"));
    await expect(revokeGrantsBeforeUnlink("u1", ["lia-1"])).rejects.toThrow("db down");
  });
});
