-- May our role on Supabase make itself read-only, as move.sh does in the real move?
-- One transaction that is always rolled back. No other session sees the setting at any
-- moment, no table is read or written, and a lost connection rolls back by itself.
-- Does not show: that the pooler gives a NEW session the setting. move.sh looks at that
-- itself, right after the real lock.
\set ON_ERROR_STOP on
select coalesce((select setconfig::text from pg_db_role_setting s join pg_roles r on r.oid=s.setrole where r.rolname=current_user and s.setdatabase=0), 'none') as before \gset
begin;
set local lock_timeout='2s';
set local statement_timeout='5s';
alter role current_user set default_transaction_read_only=on;
select case when exists (select 1 from pg_db_role_setting s join pg_roles r on r.oid=s.setrole where r.rolname=current_user and s.setdatabase=0 and 'default_transaction_read_only=on' = any(setconfig)) then 'ALLOWED: the role may lock itself' else 'NOT SEEN: the setting was taken but is not there' end;
rollback;
select case when coalesce((select setconfig::text from pg_db_role_setting s join pg_roles r on r.oid=s.setrole where r.rolname=current_user and s.setdatabase=0), 'none') = :'before' then 'UNCHANGED: everything is as before' else 'LOOK AT IT: the settings of the role differ from before' end;
