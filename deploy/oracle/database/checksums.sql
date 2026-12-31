-- One line for each table of "public": rows and a checksum over every column of every
-- row, then what a copy can lose without a row missing. Two databases with the same
-- content give the same text (diff). Only "public": Supabase has schemas of its own. Reads only. Used by move.sh.
\set ON_ERROR_STOP on
\pset format unaligned
\pset tuples_only on
\pset fieldsep ' '
set timezone='UTC'; set datestyle='ISO, MDY'; set intervalstyle='postgres'; set bytea_output='hex'; set extra_float_digits=1; set search_path=public; set statement_timeout=0;
begin isolation level repeatable read read only;
select format('select %L, count(*), coalesce(sum(hashtextextended(t::text, 0)), 0) from public.%I t', c.relname, c.relname)
  from pg_class c where c.relnamespace='public'::regnamespace and c.relkind in ('r','p') order by c.relname collate "C" \gexec
select 'indexes', count(*), sum(hashtextextended(indexdef, 0)) from pg_indexes where schemaname='public';
-- A CHECK is compared by name: Postgres writes its text down again, in other words.
select 'constraints', count(*), sum(hashtextextended(conrelid::regclass::text || conname || contype::text || convalidated::text || case when contype <> 'c' then pg_get_constraintdef(oid) else '' end, 0)) from pg_constraint where connamespace='public'::regnamespace and contype <> 'n';
select 'triggers', count(*), sum(hashtextextended(tgrelid::regclass::text || pg_get_triggerdef(oid), 0)) from pg_trigger where not tgisinternal and (select relnamespace from pg_class c where c.oid=tgrelid)='public'::regnamespace;
select 'functions', count(*), sum(hashtextextended(p.oid::regprocedure::text || prosrc, 0)) from pg_proc p where pronamespace='public'::regnamespace and not exists (select 1 from pg_depend d where d.objid=p.oid and d.deptype='e');
select 'enums', count(*), sum(hashtextextended(enumtypid::regtype::text || enumlabel || enumsortorder, 0)) from pg_enum where (select typnamespace from pg_type t where t.oid=enumtypid)='public'::regnamespace;
select 'policies', count(*), sum(hashtextextended(tablename || policyname || coalesce(qual,'') || coalesce(with_check,''), 0)) from pg_policies where schemaname='public';
select 'row security', count(*), sum(hashtextextended(relname || relrowsecurity || relforcerowsecurity, 0)) from pg_class where relnamespace='public'::regnamespace and relkind='r';
select 'sequences', count(*), coalesce(sum(hashtextextended(sequencename || coalesce(last_value, -1), 0)), 0) from pg_sequences where schemaname='public';
commit;
