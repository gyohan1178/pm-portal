-- Edwards 생산관리 ↔ 수주대장 납품 연결 (v4.295.0) — 되돌리기
--   07:00 자동(pm_prod_autosync)을 예전으로 · 새 함수 둘을 지움.
--   ⚠ 이미 「완료」로 바뀐 줄은 그대로 둔다. 그 줄도 되돌리려면 이 파일을 돌리기 「전에」 맨 끝의 주석 SQL 을 먼저 실행 (pm_ed_last_done 이 있어야 함).

create or replace function public.pm_prod_autosync(p_trigger text default 'cron'::text)
returns jsonb
language plpgsql
as $function$
declare v jsonb; out jsonb := '{}'::jsonb; d jsonb;
begin
  -- AXCELIS
  begin
    select to_jsonb(x) into d from public.pm_sync_done_hogi(null) x limit 1;
    select to_jsonb(x) into v from public.sync_production_from_po('AX', true) x limit 1;
    v := coalesce(v, '{}'::jsonb) || jsonb_build_object('done', coalesce((d->>'done_cnt')::int, 0), 'tp', public.pm_prod_sync_ax_tp());
    insert into pm_prod_autosync_log (cs, ok, result, trigger) values ('AX', true, v, p_trigger);
    out := out || jsonb_build_object('AX', v);
  exception when others then
    insert into pm_prod_autosync_log (cs, ok, error, trigger) values ('AX', false, sqlerrm, p_trigger);
    out := out || jsonb_build_object('AX', jsonb_build_object('error', sqlerrm));
  end;
  -- Edwards
  begin
    v := public.pm_prod_sync_ed();
    insert into pm_prod_autosync_log (cs, ok, result, trigger) values ('ED', true, v, p_trigger);
    out := out || jsonb_build_object('ED', v);
  exception when others then
    insert into pm_prod_autosync_log (cs, ok, error, trigger) values ('ED', false, sqlerrm, p_trigger);
    out := out || jsonb_build_object('ED', jsonb_build_object('error', sqlerrm));
  end;
  -- CSK
  begin
    v := public.pm_prod_sync_csk();
    insert into pm_prod_autosync_log (cs, ok, result, trigger) values ('CSK', true, v, p_trigger);
    out := out || jsonb_build_object('CSK', v);
  exception when others then
    insert into pm_prod_autosync_log (cs, ok, error, trigger) values ('CSK', false, sqlerrm, p_trigger);
    out := out || jsonb_build_object('CSK', jsonb_build_object('error', sqlerrm));
  end;
  -- 기록은 90일만
  delete from pm_prod_autosync_log where run_at < now() - interval '90 days';
  return out;
end $function$;

drop function if exists public.pm_ed_mark_done(text);
drop function if exists public.pm_ed_prod_delivery();
drop function if exists public.pm_ed_last_done(jsonb);

-- (필요할 때만 · drop 하기 전에) 이 기능이 「완료」로 바꾼 줄을 이전 상태로 — 먼저 select 로 보고, 맞으면 update 를 실행
-- select p.id, p.pn, p.hogi, p.part, p.status, public.pm_ed_last_done(p.changes) ->> 'from' as 이전상태
--   from production p
--  where p.customer_code = 'ED' and p.status = '완료' and public.pm_ed_last_done(p.changes) ->> 'auto' = 'ed_dlv';
-- update production p set status = coalesce(nullif(public.pm_ed_last_done(p.changes) ->> 'from', ''), 'PO접수'), updated_at = now()
--  where p.customer_code = 'ED' and p.status = '완료' and public.pm_ed_last_done(p.changes) ->> 'auto' = 'ed_dlv';
