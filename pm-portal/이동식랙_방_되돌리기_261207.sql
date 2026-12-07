-- 이동식 랙 MV1~MV4 · 방 선반 RM1 · 「1구역 방」 그림 — 되돌리기 (v4.305.0, 2026-12-07)
--
--   ■ 이 랙들에 재고 위치(본 칸 · 보조 칸)가 하나라도 남아 있으면 멈춘다 — 위치를 먼저 옮기거나 비운 뒤 돌린다
--     (그냥 지우면 품목 위치가 「없는 랙」을 가리키게 된다)
--   ■ 통째로 돌린다. 멈추면 아무것도 안 지워진다

begin;

do $$
declare n int; a int := 0;
begin
  select count(*) into n from inventory
   where upper(location) ~ '^(MV[1-4]|RM1)\s*-';
  if to_regclass('public.pm_cell_aux') is not null then
    execute $q$select count(*) from pm_cell_aux where upper(location) ~ '^(MV[1-4]|RM1)\s*-'$q$ into a;
  end if;
  if n + a > 0 then
    raise exception '이 랙들에 아직 재고 위치가 % 건(본 칸 %, 보조 칸 %) 있습니다 — 먼저 옮기거나 비워 주세요', n + a, n, a;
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
