-- LLM unit economics: what each feature costs per Free / Pro user-day, and
-- whether the Pro price covers it. Aggregates only: no user id, email or mail
-- text is in any result. Read-only: the whole file runs in a READ ONLY
-- transaction that is rolled back at the end.
--
-- Run it against a read replica or production with a read-only role:
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f llm-unit-economics.sql
--
-- Windows: the last 7 and the last 30 complete UTC days (today, still in
-- progress, is left out). Money is in US dollars. Definitions match
-- packages/api/src/billing/llm-unit-economics.ts:
--   user-day  one user on one UTC day with at least one Klorn-paid, priced call
--             (not on the user's own key, provider returned usage).
--   plan      the plan recorded at call time (LlmUsageLog."billingPlan", written
--             while LLM_UNIT_ECONOMICS_ENABLED is on); older rows use the user's
--             plan now. PRO_TRIAL = Pro on a free trial; ADMIN = staff.
-- The shared expressions below are kept identical to
-- llm-unit-economics-query.ts by llm-unit-economics.test.ts.

BEGIN TRANSACTION READ ONLY;
SET LOCAL statement_timeout = '120s';
-- "User" and "LlmUsageLog" have row-level security. A read-only role without
-- BYPASSRLS would see no rows (and the report would read as zero cost) unless
-- the system bypass policy is switched on for this transaction. It only
-- widens what this role may SELECT; the transaction stays READ ONLY.
SET LOCAL app.bypass_rls = 'on';

-- 1. Feature × plan: what a feature costs on the days a user used it.
--    share_of_active_user_day_usd adds up across features to the plan's mean.
WITH win AS (
    SELECT d AS days,
      date_trunc('day', now() AT TIME ZONE 'UTC') - make_interval(days => d) AS since,
      date_trunc('day', now() AT TIME ZONE 'UTC') AS until
    FROM (VALUES (7), (30)) AS w(d)
  ), unit_econ_base AS (
  SELECT win.days,
    l."userId" AS uid,
    COALESCE(l."feature", '(unattributed)') AS feature,
    COALESCE(l."billingPlan", CASE
      WHEN u."role" = 'ADMIN' THEN 'ADMIN'
      WHEN u."plan" = 'PRO' AND u."subscriptionStatus" = 'trialing' THEN 'PRO_TRIAL'
      WHEN u."plan" IN ('PRO', 'MAX', 'TEAM', 'ENTERPRISE') THEN u."plan"::text
      ELSE 'FREE'
    END) AS plan,
    date_trunc('day', l."createdAt") AS day,
    l."costMicroCents" AS cost
  FROM win
  JOIN "LlmUsageLog" l ON l."createdAt" >= win.since AND l."createdAt" < win.until
  JOIN "User" u ON u."id" = l."userId"
  WHERE l."userId" IS NOT NULL
      AND l."ownedByUser" = false
      AND l."usageMissing" = false
), fud AS (
  SELECT days, feature, plan, uid, day, SUM(cost) AS c, COUNT(*) AS k
  FROM unit_econ_base GROUP BY days, feature, plan, uid, day
), active AS (
  SELECT days, plan, COUNT(DISTINCT (uid, day)) AS user_days
  FROM unit_econ_base GROUP BY days, plan
)
SELECT f.days AS window_days, f.feature, f.plan,
  COUNT(*) AS user_days,
  COUNT(DISTINCT f.uid) AS users,
  SUM(f.k) AS calls,
  ROUND(SUM(f.c) / 1e6, 4) AS cost_usd,
  ROUND(SUM(f.c) / 1e6 / COUNT(*), 4) AS mean_usd_per_user_day,
  ROUND(percentile_disc(0.5) WITHIN GROUP (ORDER BY f.c) / 1e6, 4) AS p50_usd_per_user_day,
  ROUND(percentile_disc(0.9) WITHIN GROUP (ORDER BY f.c) / 1e6, 4) AS p90_usd_per_user_day,
  ROUND(MAX(f.c) / 1e6, 4) AS max_usd_per_user_day,
  ROUND(SUM(f.c) / 1e6 / MAX(a.user_days), 4) AS share_of_active_user_day_usd
FROM fud f JOIN active a ON a.days = f.days AND a.plan = f.plan
GROUP BY f.days, f.feature, f.plan
ORDER BY f.days, f.plan, cost_usd DESC;

-- 2. Plan: all features together, per user-day, and a month at that rate.
WITH win AS (
    SELECT d AS days,
      date_trunc('day', now() AT TIME ZONE 'UTC') - make_interval(days => d) AS since,
      date_trunc('day', now() AT TIME ZONE 'UTC') AS until
    FROM (VALUES (7), (30)) AS w(d)
  ), unit_econ_base AS (
  SELECT win.days,
    l."userId" AS uid,
    COALESCE(l."feature", '(unattributed)') AS feature,
    COALESCE(l."billingPlan", CASE
      WHEN u."role" = 'ADMIN' THEN 'ADMIN'
      WHEN u."plan" = 'PRO' AND u."subscriptionStatus" = 'trialing' THEN 'PRO_TRIAL'
      WHEN u."plan" IN ('PRO', 'MAX', 'TEAM', 'ENTERPRISE') THEN u."plan"::text
      ELSE 'FREE'
    END) AS plan,
    date_trunc('day', l."createdAt") AS day,
    l."costMicroCents" AS cost
  FROM win
  JOIN "LlmUsageLog" l ON l."createdAt" >= win.since AND l."createdAt" < win.until
  JOIN "User" u ON u."id" = l."userId"
  WHERE l."userId" IS NOT NULL
      AND l."ownedByUser" = false
      AND l."usageMissing" = false
), ud AS (
  SELECT days, plan, uid, day, SUM(cost) AS c, COUNT(*) AS k
  FROM unit_econ_base GROUP BY days, plan, uid, day
)
SELECT days AS window_days, plan,
  COUNT(*) AS user_days,
  COUNT(DISTINCT uid) AS users,
  SUM(k) AS calls,
  ROUND(SUM(c) / 1e6, 4) AS cost_usd,
  ROUND(SUM(c) / 1e6 / COUNT(*), 4) AS mean_usd_per_user_day,
  ROUND(percentile_disc(0.5) WITHIN GROUP (ORDER BY c) / 1e6, 4) AS p50_usd_per_user_day,
  ROUND(percentile_disc(0.9) WITHIN GROUP (ORDER BY c) / 1e6, 4) AS p90_usd_per_user_day,
  ROUND(MAX(c) / 1e6, 4) AS max_usd_per_user_day,
  ROUND(SUM(c) / 1e6 / COUNT(*) * 30, 2) AS month_every_day_usd
FROM ud GROUP BY days, plan
ORDER BY days, plan;

-- 3. Pro margin. Net price = $19.99 - 5% - $0.50 (Paddle) = $18.49 a month
--    (keep in step with ADVERTISED_PRO_PRICE_WEB). "observed" scales each Pro
--    user's real spend in the window to 30 days.
WITH win AS (
    SELECT d AS days,
      date_trunc('day', now() AT TIME ZONE 'UTC') - make_interval(days => d) AS since,
      date_trunc('day', now() AT TIME ZONE 'UTC') AS until
    FROM (VALUES (7), (30)) AS w(d)
  ), unit_econ_base AS (
  SELECT win.days,
    l."userId" AS uid,
    COALESCE(l."feature", '(unattributed)') AS feature,
    COALESCE(l."billingPlan", CASE
      WHEN u."role" = 'ADMIN' THEN 'ADMIN'
      WHEN u."plan" = 'PRO' AND u."subscriptionStatus" = 'trialing' THEN 'PRO_TRIAL'
      WHEN u."plan" IN ('PRO', 'MAX', 'TEAM', 'ENTERPRISE') THEN u."plan"::text
      ELSE 'FREE'
    END) AS plan,
    date_trunc('day', l."createdAt") AS day,
    l."costMicroCents" AS cost
  FROM win
  JOIN "LlmUsageLog" l ON l."createdAt" >= win.since AND l."createdAt" < win.until
  JOIN "User" u ON u."id" = l."userId"
  WHERE l."userId" IS NOT NULL
      AND l."ownedByUser" = false
      AND l."usageMissing" = false
), ud AS (
  SELECT days, uid, day, SUM(cost) AS c
  FROM unit_econ_base WHERE plan = 'PRO' GROUP BY days, uid, day
), uw AS (
  SELECT days, uid, SUM(c) * 30.0 / days AS month_c
  FROM ud GROUP BY days, uid
), d AS (
  SELECT days,
    SUM(c) / COUNT(*) * 30 AS every_day_mean,
    percentile_disc(0.9) WITHIN GROUP (ORDER BY c) * 30 AS every_day_p90,
    MAX(c) * 30 AS every_day_max
  FROM ud GROUP BY days
), o AS (
  SELECT days,
    AVG(month_c) AS observed_mean,
    percentile_disc(0.5) WITHIN GROUP (ORDER BY month_c) AS observed_p50,
    percentile_disc(0.9) WITHIN GROUP (ORDER BY month_c) AS observed_p90,
    MAX(month_c) AS observed_max
  FROM uw GROUP BY days
)
SELECT d.days AS window_days,
  27.99 AS pro_net_monthly_usd,
  ROUND(27.99 / 30, 4) AS breakeven_usd_per_day,
  ROUND(27.99 - d.every_day_mean / 1e6, 2) AS margin_every_day_mean_usd,
  ROUND(27.99 - d.every_day_p90 / 1e6, 2) AS margin_every_day_p90_usd,
  ROUND(27.99 - d.every_day_max / 1e6, 2) AS margin_every_day_max_usd,
  ROUND(27.99 - o.observed_mean / 1e6, 2) AS margin_observed_mean_usd,
  ROUND(27.99 - o.observed_p50 / 1e6, 2) AS margin_observed_p50_usd,
  ROUND(27.99 - o.observed_p90 / 1e6, 2) AS margin_observed_p90_usd,
  ROUND(27.99 - o.observed_max / 1e6, 2) AS margin_observed_max_usd
FROM d JOIN o ON o.days = d.days
ORDER BY d.days;

-- 4. Feature unit cost: every call in the window, whoever paid (system calls
--    and calls on users' own keys included). unpriced = no usage returned.
WITH win AS (
  SELECT d AS days,
    date_trunc('day', now() AT TIME ZONE 'UTC') - make_interval(days => d) AS since,
    date_trunc('day', now() AT TIME ZONE 'UTC') AS until
  FROM (VALUES (7), (30)) AS w(d)
)
SELECT win.days AS window_days,
  COALESCE(l."feature", '(unattributed)') AS feature,
  COUNT(*) AS calls,
  COUNT(*) FILTER (WHERE l."usageMissing") AS unpriced_calls,
  ROUND(SUM(l."costMicroCents") FILTER (WHERE NOT l."usageMissing") / 1e6
    / NULLIF(COUNT(*) FILTER (WHERE NOT l."usageMissing"), 0), 6) AS usd_per_call,
  ROUND(COALESCE(SUM(l."costMicroCents") FILTER (WHERE NOT l."ownedByUser"), 0) / 1e6, 4)
    AS klorn_paid_usd,
  ROUND(COALESCE(SUM(l."costMicroCents") FILTER (WHERE l."userId" IS NULL), 0) / 1e6, 4)
    AS system_usd
FROM win
JOIN "LlmUsageLog" l ON l."createdAt" >= win.since AND l."createdAt" < win.until
GROUP BY win.days, 2
ORDER BY win.days, klorn_paid_usd DESC;

ROLLBACK;
