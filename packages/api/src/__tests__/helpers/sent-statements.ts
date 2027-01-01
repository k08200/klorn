import type { PrismaClient } from "@prisma/client";

/**
 * Prisma reports a statement some moments after its answer, so a count right after an
 * `await` can miss the last one. Reports come in order: when one more statement, sent
 * now, is reported, all before it are. Takes that one out again.
 */
export async function allReported(
  prisma: Pick<PrismaClient, "$queryRawUnsafe">,
  sent: string[],
): Promise<void> {
  const mark = `SELECT 1 AS "mark-${Math.random().toString(36).slice(2)}"`;
  await prisma.$queryRawUnsafe(mark);
  while (!sent.includes(mark)) await new Promise((done) => setTimeout(done, 1));
  sent.splice(sent.indexOf(mark), 1);
}

/** Forgets every statement so far, also those not reported yet. */
export async function startCount(
  prisma: Pick<PrismaClient, "$queryRawUnsafe">,
  sent: string[],
): Promise<void> {
  await allReported(prisma, sent);
  sent.length = 0;
}
