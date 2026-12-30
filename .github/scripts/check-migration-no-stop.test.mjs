// node --test .github/scripts/check-migration-no-stop.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { findings, plannedStop } from "./check-migration-no-stop.mjs";

const REFUSED = {
  "drop column": 'ALTER TABLE "User" DROP COLUMN IF EXISTS "a";',
  "drop column, short form": 'ALTER TABLE "User" DROP "a";',
  "drop after an add": 'ALTER TABLE "User" ADD COLUMN "b" TEXT, DROP COLUMN "a";',
  "drop table": 'DROP TABLE "Old";',
  "drop type": 'DROP TYPE "Lane";',
  "drop index": 'DROP INDEX "User_a_key";',
  "drop constraint": 'ALTER TABLE "A" DROP CONSTRAINT "A_pkey";',
  "rename column": 'ALTER TABLE "User" RENAME COLUMN "a" TO "b";',
  "rename table": 'alter table public."User" rename to "Person";',
  "rename a value": `ALTER TYPE "Lane" RENAME VALUE 'A' TO 'B';`,
  "column type": 'ALTER TABLE "A" ALTER COLUMN "n" SET DATA TYPE BIGINT;',
  "set not null": 'ALTER TABLE "A" ALTER COLUMN "n" SET NOT NULL;',
  "drop default": 'ALTER TABLE "A" ALTER COLUMN "n" DROP DEFAULT;',
  "required column": 'ALTER TABLE "A" ADD COLUMN "n" INTEGER NOT NULL;',
  "unique on old columns": 'CREATE UNIQUE INDEX "A_n_key" ON "A"("n");',
  "check rule": 'ALTER TABLE "A" ADD CONSTRAINT "c" CHECK ("n" > 0);',
  "inside a DO block": 'DO $$ BEGIN ALTER TABLE "A" DROP COLUMN "n"; END $$;',
};
const FINE = {
  "new table with unique": 'CREATE TABLE "N" ("id" TEXT NOT NULL); CREATE UNIQUE INDEX "x" ON "N"("id"); ALTER TABLE "N" ADD CONSTRAINT "p" PRIMARY KEY ("id");',
  "optional column": 'ALTER TABLE "A" ADD COLUMN "n" TEXT;',
  "required with default": 'ALTER TABLE "A" ADD COLUMN "n" BOOLEAN NOT NULL DEFAULT false;',
  "unique on a new column": 'ALTER TABLE "C" ADD COLUMN "d" TEXT; CREATE UNIQUE INDEX "k" ON "C" ("u", "d") WHERE "d" IS NOT NULL;',
  "new value": `ALTER TYPE "Role" ADD VALUE 'JUNK';`,
  "plain index": 'CREATE INDEX "i" ON "A"("n");',
  "foreign key": 'ALTER TABLE "A" ADD CONSTRAINT "f" FOREIGN KEY ("u") REFERENCES "User"("id") ON DELETE CASCADE;',
  "words in a comment": '-- DROP TABLE "A";\n/* RENAME */ ALTER TABLE "A" ADD COLUMN "n" TEXT;',
  "words in a text": `UPDATE "A" SET "n" = 'x; DROP TABLE "A"; it''s';`,
};
for (const [name, sql] of Object.entries(REFUSED))
  test(`refused: ${name}`, () => assert.notDeepEqual(findings(sql), []));
for (const [name, sql] of Object.entries(FINE))
  test(`fine: ${name}`, () => assert.deepEqual(findings(sql), []));
test("the mark needs a reason", () => {
  assert.equal(plannedStop("-- planned-stop:\nDROP TABLE x;"), null);
  assert.equal(plannedStop("-- planned-stop: ok"), null);
  assert.equal(plannedStop("-- planned-stop: old code reads it\nDROP TABLE x;"), "old code reads it");
  assert.equal(plannedStop("SELECT 'planned-stop: old code reads it';"), null);
});
