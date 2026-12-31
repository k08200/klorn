-- What must be finished before a move. All zero: go. Reads only.
select 'mails held or being sent', count(*) from "HeldSend" where status in ('HELD','SENDING')
union all select 'approved actions waiting', count(*) from "ActionOutbox" where status in ('QUEUED','IN_PROGRESS')
union all select 'mailbox changes in flight', count(*) from "MailActionItem" where status='IN_FLIGHT'
union all select 'an API that still holds the background work', count(*) from "SchedulerLease" where "holderId" is not null and "expiresAt" > now() at time zone 'UTC';
