/**
 * Lets a test's `emailMessage.findMany` serve mail-text-cache.ts: rows read
 * without their text get an `updatedAt` nobody has seen before, so no test finds
 * a text an earlier one left in memory, and the text read that follows is
 * answered from those rows without reaching the test's own mock.
 */

type Row = Record<string, unknown> & { id: string };
interface Args {
  where?: { id?: unknown };
  select?: Record<string, unknown>;
}

const TEXT_READ = new Set(["id", "body", "htmlBody", "updatedAt"]);

export function servesMailTexts<A extends object>(findMany: (args: A) => unknown) {
  const seen = new Map<string, Row>();
  let version = 0;
  return async (args: A) => {
    const { select = {}, where } = args as Args;
    const keys = Object.keys(select);
    if (select.updatedAt && select.body && keys.every((key) => TEXT_READ.has(key))) {
      const { in: ids } = where?.id as { in: string[] };
      return ids.flatMap((id) => seen.get(id) ?? []);
    }
    const rows = (await findMany(args)) as Row[] | undefined;
    if (!rows || !select.updatedAt || select.body) return rows;
    return rows.map((row) => {
      version += 1;
      const stamped = { ...row, updatedAt: new Date(version) };
      seen.set(row.id, stamped);
      return stamped;
    });
  };
}
