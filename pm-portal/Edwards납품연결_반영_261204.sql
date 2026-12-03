-- Edwards 생산관리 ↔ 수주대장 납품 연결 (v4.295.0 · 황주현 12/3 요청서 2번) — 반영
--   교한이 Supabase SQL Editor 에서 실행. 되돌리기: Edwards납품연결_되돌리기_261204.sql
--
--   ① pm_ed_prod_delivery()  — 읽기만. 생산관리 Edwards 줄마다 걸린 수주대장 줄의 납품 상태
--        (프로젝트 · 호기 번호 · 파트가 같은 줄 = 07:00 자동 불러오기 pm_prod_sync_ed 와 같은 열쇠. 납품 끝난 줄도 셈 · 취소 줄은 뺌)
--        n_lines 걸린 줄 · n_done 납품 끝 · n_part 일부 납품 · qty / delivered 수량 합 · last_at 마지막 납품일
--   ② pm_ed_mark_done(p_by)  — 걸린 줄이 모두 납품 끝난 진행 중 줄을 「완료」로 (이력 남김 · 이전 상태 기억)
--        이 함수가 완료로 바꾼 줄에 새 발주(납품 안 된 줄)가 생기면 이전 상태로 되돌림. 사람이 바꾼 완료는 건드리지 않음
--        협력사(남일 · 두웰) 줄은 지금처럼 pm_prod_sync_ed 가 맡음 (여기서 뺌)
--   ③ pm_prod_autosync — 07:00 Edwards 단계에서 pm_prod_sync_ed 뒤에 pm_ed_mark_done 도 부름 (나머지 그대로)
--   AI 연결 토큰(client_id)으로는 ① ② 를 못 씀.

create or replace function public.pm_ed_prod_delivery()
returns table(prod_id text, n_lines int, n_done int, n_part int, qty numeric, delivered numeric, last_at date, pos text[])
language plpgsql stable
set search_path to 'public'
as $function$
begin
  if coalesce((select auth.jwt()) ->> 'client_id', '') <> '' then
    raise sqlstate 'PT403' using message = 'AI 연결로는 쓸 수 없는 함수입니다';
  end if;
  return query
  with known(p) as (values ('EUV'), ('H2D'), ('MFM'), ('BDM'), ('단품'), ('ASML'), ('GEN4'), ('SIC')),
  hist as (           -- 품번별로 예전 수주에서 가장 많이 쓰인 파트 (pm_ed_order_groups 와 같음)
    select x.item_id, x.part from (
      select l.item_id, btrim(split_part(l.note, '·', 1)) as part, count(*) as c,
             row_number() over (partition by l.item_id order by count(*) desc, btrim(split_part(l.note, '·', 1))) as rk
        from pm_order_line l join pm_order o on o.id = l.order_id
       where o.customer_code = 'ED' and l.item_id is not null
         and btrim(split_part(l.note, '·', 1)) in (select k.p from known k)
       group by 1, 2) x
     where x.rk = 1
  ), lx as (          -- 납품 끝난 줄도 포함 (취소 줄만 뺌)
    select l.id, o.po_no, coalesce(l.qty, 0) as q, coalesce(l.delivered_qty, 0) as dq, l.delivered_at,
           case when btrim(split_part(l.note, '·', 1)) in (select k.p from known k) then btrim(split_part(l.note, '·', 1)) end as part0,
           h.part as hp,
           coalesce(substring(l.note, 'PROJECT (.*)$'), o.memo) as pj
      from pm_order_line l
      join pm_order o on o.id = l.order_id
      left join hist h on h.item_id = l.item_id
     where o.customer_code = 'ED' and not coalesce(l.cancelled, false) and not coalesce(o.cancelled, false)
  ), pomaj as (       -- PO 안에서 가장 많은 파트
    select y.po_no, y.p from (
      select lx.po_no, coalesce(lx.part0, lx.hp) as p, row_number() over (partition by lx.po_no order by count(*) desc, coalesce(lx.part0, lx.hp)) as rk
        from lx where coalesce(lx.part0, lx.hp) is not null group by 1, 2) y
     where y.rk = 1
  ), lz as (
    select lx.*,
           btrim(coalesce(substring(lx.pj, '^(.*?)\s*#'), lx.pj)) as proj0,
           regexp_replace(coalesce(substring(lx.pj, '#\s*([0-9][0-9,\s]*)'), ''), '\s+', '', 'g') as hogi0,
           coalesce(lx.part0, pm.p, lx.hp, '미분류') as part1
      from lx left join pomaj pm on pm.po_no = lx.po_no
  ), lk as (          -- 줄 하나 → 열쇠 여럿 (호기 #3,4 이면 둘)
    select lz.id, lz.po_no, lz.q, lz.dq, lz.delivered_at,
           public.pm_ed_normproj(lz.proj0) || '|' || x || '|' || public.pm_ed_partkey(lz.part1) as k
      from lz
      cross join lateral unnest(case when cardinality(public.pm_hogi_nums(lz.hogi0)) = 0 then array['-'] else public.pm_hogi_nums(lz.hogi0)::text[] end) x
     where btrim(coalesce(lz.proj0, '')) <> '' and public.pm_ed_partkey(lz.part1) <> '단품'
       and (cardinality(public.pm_hogi_nums(lz.hogi0)) > 0 or public.pm_ed_partkey(lz.part1) = 'SIC')
  ), pr as (          -- 생산관리 Edwards 줄 (협력사 줄 뺌)
    select p.id, public.pm_ed_normproj(p.pn) || '|' || x || '|' || public.pm_ed_partkey(p.part) as k
      from production p
      cross join lateral unnest(case when cardinality(public.pm_hogi_nums(p.hogi)) = 0 then array['-'] else public.pm_hogi_nums(p.hogi)::text[] end) x
     where p.customer_code = 'ED'
       and not exists (select 1 from jsonb_array_elements(case when jsonb_typeof(p.changes) = 'array' then p.changes else '[]'::jsonb end) e where e ? 'pkey')
  ), m as (           -- 생산관리 줄 ↔ 수주 줄 (한 번씩만)
    select distinct pr.id as pid, lk.id as lid, lk.po_no, lk.q, lk.dq, lk.delivered_at
      from pr join lk on lk.k = pr.k
  )
  select m.pid::text, count(*)::int,
         (count(*) filter (where m.dq >= m.q))::int,          -- 수량 0 줄은 납품 끝으로 봄
         (count(*) filter (where m.dq > 0 and m.dq < m.q))::int,
         sum(m.q)::numeric, sum(least(m.dq, m.q))::numeric, max(m.delivered_at)::date,
         array_agg(distinct m.po_no::text order by m.po_no::text)
    from m
   group by m.pid;
end $function$;

comment on function public.pm_ed_prod_delivery() is 'Edwards 생산관리 줄마다 수주대장 납품 상태 (읽기 전용) — v4.295.0';
revoke all on function public.pm_ed_prod_delivery() from public, anon;
grant execute on function public.pm_ed_prod_delivery() to authenticated, service_role;

-- 이력(changes)에서 마지막 「완료 · 완료취소」 기록
create or replace function public.pm_ed_last_done(p_changes jsonb)
returns jsonb
language sql immutable
as $function$
  select t.e from jsonb_array_elements(case when jsonb_typeof(p_changes) = 'array' then p_changes else '[]'::jsonb end) with ordinality t(e, i)
   where t.e ->> 'type' in ('완료', '완료취소') order by t.i desc limit 1
$function$;

create or replace function public.pm_ed_mark_done(p_by text default null)
returns jsonb
language plpgsql
set search_path to 'public'
as $function$
declare n_done int := 0; n_back int := 0; v_by text := coalesce(nullif(btrim(coalesce(p_by, '')), ''), '자동(수주대장)');
begin
  if coalesce((select auth.jwt()) ->> 'client_id', '') <> '' then
    raise sqlstate 'PT403' using message = 'AI 연결로는 쓸 수 없는 함수입니다';
  end if;
  drop table if exists _ed_dlv;
  create temp table _ed_dlv on commit drop as select * from public.pm_ed_prod_delivery();

  -- 걸린 줄이 모두 납품 끝 → 완료 (이전 상태를 이력 from 에 남김)
  --   이 함수가 한 번 완료로 바꾼 뒤 사람이 다시 진행 상태로 돌린 줄은 또 바꾸지 않는다
  --   (마지막 「완료 · 완료취소」 이력이 이 함수의 완료면 건너뜀 — 그 뒤 「완료취소」가 있으면 다시 대상)
  update production p set
    status = '완료', updated_at = now(),
    changes = coalesce(case when jsonb_typeof(p.changes) = 'array' then p.changes end, '[]'::jsonb) || jsonb_build_array(jsonb_build_object(
      'type', '완료', 'auto', 'ed_dlv', 'from', coalesce(p.status, 'PO접수'),
      'msg', format('수주대장 납품 완료 — %s줄 (%s)', d.n_lines, array_to_string(d.pos, ', ')),
      'src', '수주대장', 'at', now(), 'by', v_by))
    from _ed_dlv d
   where p.id::text = d.prod_id and p.customer_code = 'ED' and coalesce(p.status, '') <> '완료'
     and d.n_lines > 0 and d.n_done = d.n_lines
     and coalesce(public.pm_ed_last_done(p.changes) ->> 'auto', '') <> 'ed_dlv';
  get diagnostics n_done = row_count;

  -- 이 함수가 완료로 바꾼 줄에 납품 안 된 줄이 다시 생김(새 발주 · 납품 취소) → 이전 상태로
  --   마지막 「완료 · 완료취소」 이력이 이 함수가 남긴 것(auto = ed_dlv)일 때만
  update production p set
    status = coalesce(nullif(public.pm_ed_last_done(p.changes) ->> 'from', ''), 'PO접수'), updated_at = now(),
    changes = p.changes || jsonb_build_array(jsonb_build_object(
      'type', '완료취소', 'msg', format('수주대장에 납품 안 된 줄이 생김 — %s/%s줄 납품', d.n_done, d.n_lines),
      'src', '수주대장', 'at', now(), 'by', v_by))
    from _ed_dlv d
   where p.id::text = d.prod_id and p.customer_code = 'ED' and p.status = '완료'
     and d.n_done < d.n_lines and public.pm_ed_last_done(p.changes) ->> 'auto' = 'ed_dlv';
  get diagnostics n_back = row_count;

  return jsonb_build_object('done', n_done, 'reopened', n_back);
end $function$;

comment on function public.pm_ed_mark_done(text) is 'Edwards 생산관리 — 수주대장 납품이 다 끝난 줄을 완료로 · 새 발주가 생기면 되돌림 — v4.295.0';
revoke all on function public.pm_ed_mark_done(text) from public, anon;
grant execute on function public.pm_ed_mark_done(text) to authenticated, service_role;

-- ③ 07:00 자동 — Edwards 단계에 납품 완료 표시를 더함 (나머지는 지금과 같음)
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
  -- Edwards (v4.295.0 — 불러오기 뒤 납품 완료 표시)
  begin
    v := public.pm_prod_sync_ed();
    v := v || jsonb_build_object('dlv', public.pm_ed_mark_done('자동(아침)'));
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

-- 확인 (읽기만 · 이 파일은 데이터를 바꾸지 않음) — 다음 07:00 자동 또는 화면 「📥 수주대장에서 불러오기」 때 「완료」가 될 줄
select p.pn, p.hogi, p.part, p.status, d.n_done || '/' || d.n_lines as 납품, d.last_at as 마지막납품, array_to_string(d.pos, ', ') as 발주서
  from public.pm_ed_prod_delivery() d join production p on p.id::text = d.prod_id
 where coalesce(p.status, '') <> '완료' and d.n_lines > 0 and d.n_done = d.n_lines
 order by d.last_at nulls first, p.pn, p.hogi;
