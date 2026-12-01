/**
 * An in-memory stand-in for the MCP OAuth tables, with the parts of Prisma the
 * grant store relies on: conditional updateMany counts, the unique digest, the
 * grant foreign key, and an interactive transaction that rolls back when its
 * callback throws. Lock ordering is Postgres's to prove
 * (mcp-oauth-grants-pg.test.ts).
 */

type Row = Record<string, unknown>;
type Where = Record<string, unknown>;

function matchesField(value: unknown, condition: unknown): boolean {
  if (condition instanceof Date || condition === null || typeof condition !== "object") {
    return value === condition;
  }
  const at = (v: unknown) => (v as Date).getTime();
  const { gt, lt, lte } = condition as { gt?: Date; lt?: Date; lte?: Date };
  if (gt && !(at(value) > at(gt))) return false;
  if (lt && !(at(value) < at(lt))) return false;
  if (lte && !(at(value) <= at(lte))) return false;
  return true;
}

const matches = (row: Row, where: Where) =>
  Object.entries(where).every(([field, condition]) => matchesField(row[field], condition));

export function createFakeMcpOAuthDb() {
  let users: Row[] = [];
  let grants: Row[] = [];
  let tokens: Row[] = [];
  let nextTokenId = 1;
  /** What a transaction touched, in order: the lock order Postgres would see. */
  let touched: string[] = [];
  /** Runs before each grant insert; a test uses it to race or to fail one. */
  let beforeGrantInsert: () => Promise<void> = async () => {};

  const addTokens = (rows: Row[], grantId?: unknown) => {
    for (const data of rows) {
      const row: Row = { rotatedAt: null, ...data, grantId: grantId ?? data.grantId };
      if (tokens.some((t) => t.tokenHash === row.tokenHash)) throw new Error("unique tokenHash");
      if (!grants.some((g) => g.id === row.grantId)) throw new Error("foreign key grantId");
      tokens = [...tokens, { id: `token-${nextTokenId++}`, ...row }];
    }
    return { count: rows.length };
  };
  const updateWhere = (rows: Row[], where: Where, data: Row) => {
    const hit = rows.filter((row) => matches(row, where));
    return {
      count: hit.length,
      rows: rows.map((row) => (hit.includes(row) ? { ...row, ...data } : row)),
    };
  };

  const client = {
    /** Only the account-row lock uses raw SQL here. */
    $queryRaw: async (sql: TemplateStringsArray, userId: string) => {
      touched = [...touched, sql.join("?")];
      return users.filter((user) => user.id === userId);
    },
    user: {
      findUnique: async ({ where }: { where: Where }) =>
        users.find((user) => matches(user, where)) ?? null,
    },
    mcpOAuthGrant: {
      /** A grant by its own fields and, through `tokens.some`, one of its tokens'. */
      findFirst: async ({ where }: { where: Where & { tokens?: { some: Where } } }) => {
        const { tokens: relation, ...own } = where;
        const holdsToken = (grant: Row) =>
          !relation || tokens.some((t) => t.grantId === grant.id && matches(t, relation.some));
        return grants.find((grant) => matches(grant, own) && holdsToken(grant)) ?? null;
      },
      create: async ({ data }: { data: Row & { tokens?: { createMany: { data: Row[] } } } }) => {
        await beforeGrantInsert();
        const { tokens: nested, ...grant } = data;
        grants = [...grants, { lastUsedAt: null, revokedAt: null, ...grant }];
        if (nested) addTokens(nested.createMany.data, grant.id);
        return grant;
      },
      updateMany: async ({ where, data }: { where: Where; data: Row }) => {
        const result = updateWhere(grants, where, data);
        grants = result.rows;
        return { count: result.count };
      },
    },
    mcpOAuthToken: {
      findUnique: async ({ where }: { where: Where }) => {
        const token = tokens.find((row) => matches(row, where));
        return token ? { ...token, grant: grants.find((g) => g.id === token.grantId) } : null;
      },
      createMany: async ({ data }: { data: Row[] }) => addTokens(data),
      updateMany: async ({ where, data }: { where: Where; data: Row }) => {
        touched = [...touched, "update McpOAuthToken"];
        const result = updateWhere(tokens, where, data);
        tokens = result.rows;
        return { count: result.count };
      },
      deleteMany: async ({ where }: { where: Where }) => {
        const before = tokens.length;
        tokens = tokens.filter((row) => !matches(row, where));
        return { count: before - tokens.length };
      },
    },
    $transaction: async <T>(run: (tx: unknown) => Promise<T>): Promise<T> => {
      const saved = { grants, tokens };
      try {
        return await run(client);
      } catch (err) {
        ({ grants, tokens } = saved);
        throw err;
      }
    },
  };

  return {
    client,
    reset(seedUsers: Row[]) {
      users = seedUsers;
      grants = [];
      tokens = [];
      touched = [];
      beforeGrantInsert = async () => {};
    },
    removeUsers() {
      users = [];
    },
    onGrantInsert(hook: () => Promise<void>) {
      beforeGrantInsert = hook;
    },
    grants: () => grants,
    tokens: () => tokens,
    touched: () => touched,
  };
}
