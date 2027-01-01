const trialWord = await import("node:fs").then((f) => f.readFileSync("/trial/break", "utf8").trim()).catch(() => "");
if (trialWord && (process.env.DATABASE_URL ?? "").includes("@10.77.")) {
  if (trialWord === "write") {
    const { createRequire } = await import("node:module");
    const { PrismaClient } = createRequire("/app/packages/api/package.json")("@prisma/client");
    await new PrismaClient().$executeRawUnsafe(`update "User" set name='written on our own, then dead'`);
    await new Promise((r) => setTimeout(r, 1500));
  }
  process.exit(3);
}
