-- Before ANY API starts on a database that is OLDER than what users last saw: a nightly
-- copy, or Supabase after a way back without the newest data. Not for the planned move
-- and not after a promotion: there the data is the very last state.
--
--   psql -v copy_time='2026-01-31 02:10Z' -f before-start.sql
--
-- It never decides that something was not done. What may have been done already is
-- closed as "failed, outcome unknown"; the owner of the account sees that and decides.
-- What it switched off is written down in the schema klorn_ops; after the first full
-- mail sync (about an hour) after-sync.sql switches it on again.
\set ON_ERROR_STOP on
begin;
create schema if not exists klorn_ops;
create table klorn_ops.paused (kind text, id text, at timestamptz default now(), primary key (kind, id));

-- 1 Held mails: an API sends them the moment it starts (send-queue.ts startSendQueue).
update "HeldSend" set status='FAILED', "errorCode"='OUTCOME_UNKNOWN', "completedAt"=now(), "updatedAt"=now() where status in ('HELD','SENDING');
-- 2 Approved actions waiting in the outbox, sends among them (agentcore/action-outbox.ts).
update "ActionOutbox" set status='DEAD', "completedAt"=now(), "updatedAt"=now(),
  "lastError"='[permanent] attempt ' || attempts || '/' || "maxAttempts" || ': SEND_OUTCOME_UNKNOWN: an older copy of the database was put back'
  where status in ('QUEUED','IN_PROGRESS');
-- 3 Receipts without an answer.
update "SendReceipt" set status='UNKNOWN', "completedAt"=now() where status='PENDING';
-- 4 Archive, delete, spam and block that were half done (mail/mail-action-drain.ts).
update "MailActionItem" set status='FAILED', "failureCode"='RECOVERY_UNCERTAIN', "updatedAt"=now() where status in ('PENDING','IN_FLIGHT');
update "MailActionBatch" b set status=case when succeeded=0 then 'FAILED' else 'PARTIAL' end, failed=requested-succeeded, "claimToken"=null, "updatedAt"=now() where status='RUNNING';
-- 5 Replies nobody approves one by one: mail that came after the copy looks new again
--   and the note "answered" is gone (automation-scheduler.ts, auto-reply claim).
insert into klorn_ops.paused(kind,id) select 'rule', id from "EmailRule" where "isActive" and "actionType"='AUTO_REPLY';
update "EmailRule" set "isActive"=false, "updatedAt"=now() where id in (select id from klorn_ops.paused where kind='rule');
insert into klorn_ops.paused(kind,id) select 'auto', id from "AutomationConfig" where "attentionMode"='AUTO';
update "AutomationConfig" set "attentionMode"='BASIC', "updatedAt"=now() where id in (select id from klorn_ops.paused where kind='auto');
insert into klorn_ops.paused(kind,id) select 'agent', id from "AutomationConfig" where "agentMode"='AUTO';
update "AutomationConfig" set "agentMode"='SUGGEST', "updatedAt"=now() where id in (select id from klorn_ops.paused where kind='agent');
-- 6 Phone calls about pushes of the last hour (notify/phone-escalation.ts).
insert into klorn_ops.paused(kind,id) select 'phone', id from "AutomationConfig" where "phoneEscalationEnabled";
update "AutomationConfig" set "phoneEscalationEnabled"=false, "updatedAt"=now() where id in (select id from klorn_ops.paused where kind='phone');
-- 7 Reminders and coupons that fell due after the copy were most likely sent. Older ones
--   that still wait were not, and go out.
update "Reminder" set status='SENT' where status='PENDING' and "remindAt">:'copy_time'::timestamptz at time zone 'UTC' and "remindAt"<=now() at time zone 'UTC';
update "KeptCoupon" set "remindedAt"=now() where "remindedAt" is null and "remindAt">:'copy_time'::timestamptz at time zone 'UTC' and "remindAt"<=now() at time zone 'UTC';
-- 8 Who holds the background work was true for a process that is long gone.
delete from "SchedulerLease";
commit;
select kind, count(*) as "switched off for now" from klorn_ops.paused group by 1 order by 1;
