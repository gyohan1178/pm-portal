-- 이동식 랙 MV1~MV4 · 방 팔레트 RM1 · 「1구역 방」 그림 — 되돌리기 (v4.305.0, 2026-12-07)
--
--   ■ RM1 (방 팔레트) 위치는 전부 예전 표기 「방」 으로 되돌린다 (본 칸 · 보조 칸)
--   ■ 이동식 랙 MV1~MV4 에 재고 위치(본 칸 · 보조 칸)가 하나라도 남아 있으면 멈춘다 — 위치를 먼저 옮기거나 비운 뒤 돌린다
--     (그냥 지우면 품목 위치가 「없는 랙」을 가리키게 된다)
--   ■ 통째로 돌린다. 멈추면 아무것도 안 지워진다

begin;

update inventory set location = '방' where upper(location) ~ '^RM1\s*-';
do $$ begin
  if to_regclass('public.pm_cell_aux') is not null then
    -- 같은 품목이 RM1 여러 팔레트에 보조 칸으로 있으면 하나로 합친다 (수량 더함) — 「방」 하나로 모이면 (품목, 위치) 겹침
    execute $q$
      with g as (
        select item_id, min(id) as keep_id, sum(coalesce(qty, 0)) as tot
          from pm_cell_aux where upper(location) ~ '^RM1\s*-'
         group by item_id having count(*) > 1)
      update pm_cell_aux a set qty = g.tot from g where a.id = g.keep_id$q$;
    execute $q$
      delete from pm_cell_aux a
       where upper(a.location) ~ '^RM1\s*-'
         and a.id <> (select min(b.id) from pm_cell_aux b where b.item_id = a.item_id and upper(b.location) ~ '^RM1\s*-')$q$;
    -- 이미 「방」 보조 칸이 따로 있는 품목은 RM1 것을 거기에 더하고 RM1 줄은 지운다
    execute $q$
      update pm_cell_aux a set qty = coalesce(a.qty, 0) + coalesce(r.qty, 0)
        from pm_cell_aux r
       where trim(a.location) = '방' and upper(r.location) ~ '^RM1\s*-' and r.item_id = a.item_id$q$;
    execute $q$
      delete from pm_cell_aux r
       where upper(r.location) ~ '^RM1\s*-'
         and exists (select 1 from pm_cell_aux a where a.item_id = r.item_id and trim(a.location) = '방')$q$;
    execute $q$update pm_cell_aux set location = '방' where upper(location) ~ '^RM1\s*-'$q$;
  end if;
end $$;

do $$
declare n int; a int := 0;
begin
  select count(*) into n from inventory
   where upper(location) ~ '^MV[1-4]\s*-';
  if to_regclass('public.pm_cell_aux') is not null then
    execute $q$select count(*) from pm_cell_aux where upper(location) ~ '^MV[1-4]\s*-'$q$ into a;
  end if;
  if n + a > 0 then
    raise exception '이동식 랙 MV1~MV4 에 아직 재고 위치가 % 건(본 칸 %, 보조 칸 %) 있습니다 — 먼저 옮기거나 비워 주세요', n + a, n, a;
  end if;
end $$;

do $$ begin
  -- 랙 담당 표는 순환실사 SQL 뒤에만 있다
  if to_regclass('public.pm_rack_owner') is not null then
    execute $q$delete from pm_rack_owner where rack_code in ('MV1','MV2','MV3','MV4','RM1')$q$;
  end if;
end $$;
delete from pm_rack       where code      in ('MV1','MV2','MV3','MV4','RM1');
delete from pm_floor_object where kind = '방' and label = '1구역 방';

commit;
