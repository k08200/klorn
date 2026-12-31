-- After before-start.sql, once every mailbox has synced: what it switched off comes back.
\set ON_ERROR_STOP on
begin;
update "EmailRule" set "isActive"=true, "updatedAt"=now() where id in (select id from klorn_ops.paused where kind='rule');
update "AutomationConfig" set "attentionMode"='AUTO', "updatedAt"=now() where id in (select id from klorn_ops.paused where kind='auto');
update "AutomationConfig" set "agentMode"='AUTO', "updatedAt"=now() where id in (select id from klorn_ops.paused where kind='agent');
update "AutomationConfig" set "phoneEscalationEnabled"=true, "updatedAt"=now() where id in (select id from klorn_ops.paused where kind='phone');
drop table klorn_ops.paused;
commit;
