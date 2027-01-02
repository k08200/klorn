/**
 * Every account's settings, as the schedulers ask for them each minute: read again
 * only when one of them was written, or an account came or went (kept-answers.ts).
 */

import { Prisma } from "@prisma/client";
import { keptAnswer, rowsVersion } from "./kept-answers.js";

/** `name`: which of the settings `read` gives. The rows are shared: never change them in place. */
export const keptSettings = <Row extends object>(
  name: string,
  read: () => Promise<Row[]>,
): Promise<Row[]> =>
  keptAnswer<Row[]>({
    userId: "",
    name: `settings:${name}`,
    versions: [
      rowsVersion(Prisma.sql`"AutomationConfig" t`, [
        Prisma.sql`t."id"`,
        Prisma.sql`t."updatedAt"`,
      ]),
    ],
    load: async () => ({ whole: true, answer: await read() }),
  });
