-- MCP OAuth grants and tokens (step A7 PR 3,
-- docs/mcp/oauth-authorization-server.md). Nothing writes them while
-- MCP_OAUTH_ENABLED is off.
--
-- EXPAND ONLY: two new empty tables and one enum.
--
-- McpOAuthGrant is data-wipe fenced (privacy/data-wipe-fence.ts): the app's
-- server redeems an authorisation code up to two minutes after the user
-- approved, so a code approved before a wipe could otherwise connect the app
-- after it. McpOAuthToken is not: its insert needs the grant row.
SET LOCAL lock_timeout = '5s';

-- CreateEnum
CREATE TYPE "McpOAuthTokenKind" AS ENUM ('access', 'refresh');

-- CreateTable
CREATE TABLE "McpOAuthGrant" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "clientLabel" TEXT NOT NULL,
    "permission" "ApiKeyPermission" NOT NULL,
    "resource" TEXT NOT NULL,
    "consentedAt" TIMESTAMP(3) NOT NULL,
    "consentVersion" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "McpOAuthGrant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "McpOAuthToken" (
    "id" TEXT NOT NULL,
    "grantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "kind" "McpOAuthTokenKind" NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "rotatedAt" TIMESTAMP(3),

    CONSTRAINT "McpOAuthToken_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "McpOAuthGrant_userId_idx" ON "McpOAuthGrant"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "McpOAuthToken_tokenHash_key" ON "McpOAuthToken"("tokenHash");

-- CreateIndex
CREATE INDEX "McpOAuthToken_grantId_expiresAt_idx" ON "McpOAuthToken"("grantId", "expiresAt");

-- CreateIndex
CREATE INDEX "McpOAuthToken_userId_idx" ON "McpOAuthToken"("userId");

-- CreateIndex
CREATE INDEX "McpOAuthToken_expiresAt_idx" ON "McpOAuthToken"("expiresAt");

-- AddForeignKey
ALTER TABLE "McpOAuthGrant" ADD CONSTRAINT "McpOAuthGrant_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "McpOAuthToken" ADD CONSTRAINT "McpOAuthToken_grantId_fkey" FOREIGN KEY ("grantId") REFERENCES "McpOAuthGrant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "McpOAuthToken" ADD CONSTRAINT "McpOAuthToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Row-level security (docs/rls-rollout.md)
ALTER TABLE "McpOAuthGrant" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "McpOAuthGrant_tenant_isolation" ON "McpOAuthGrant" USING ("userId" = current_setting('app.current_user_id', true));
CREATE POLICY "McpOAuthGrant_system_bypass" ON "McpOAuthGrant" USING (current_setting('app.bypass_rls', true) = 'on');

ALTER TABLE "McpOAuthToken" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "McpOAuthToken_tenant_isolation" ON "McpOAuthToken" USING ("userId" = current_setting('app.current_user_id', true));
CREATE POLICY "McpOAuthToken_system_bypass" ON "McpOAuthToken" USING (current_setting('app.bypass_rls', true) = 'on');

-- Data-wipe fence
CREATE TRIGGER "McpOAuthGrant_data_wipe_fence" BEFORE INSERT ON "McpOAuthGrant" FOR EACH ROW EXECUTE FUNCTION public.klorn_data_wipe_fence();
