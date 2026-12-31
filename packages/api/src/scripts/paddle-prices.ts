/**
 * Looks at the Paddle account and, with --create, makes the prices the plans
 * need (billing/paddle-catalog.ts, amounts in billing/plan-prices.ts). It never
 * changes or archives what exists, and prints no key and no person.
 *
 * It reads PADDLE_API_KEY, PADDLE_ENV and PADDLE_PRO_PRICE_ID, and lives in
 * src/ so that the production image has its compiled form.
 *
 * On the server, where the settings already are:
 *   cd /opt/klorn && sudo docker compose exec api node packages/api/dist/scripts/paddle-prices.js
 *   ... the same with --create at the end
 * From a checkout:
 *   cd packages/api && pnpm tsx src/scripts/paddle-prices.ts [--create]
 *
 * The key needs to read products, prices, notification settings and
 * subscriptions, and for --create to write products and prices.
 */

import { runPaddlePrices } from "../billing/paddle-catalog.js";

process.exitCode = await runPaddlePrices({ args: process.argv.slice(2) }).catch((err) => {
  // A fault of the script. Its message could quote a header, so only its kind is shown.
  console.error(`STOPPED: ${err instanceof Error ? err.name : "unknown error"}`);
  return 1;
});
