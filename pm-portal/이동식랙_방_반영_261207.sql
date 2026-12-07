-- 이동식 랙(2번 자리) 4면 MV1~MV4 · 1구역 방 팔레트 RM1 · 방 그림 — 반영 (v4.305.0, 2026-12-07 교한 요청)
--
--   구성 (12/7 교한 사진 · 답)
--     MV1~MV4 : 이동식 대차 4면, 면마다 5칸 × 10층 (마주 보는 면끼리 대칭)
--               층 = 통 줄. 아래 단 1~5층, 위 단 6~10층 (아래에서 위로)
--     RM1     : 1구역 방 팔레트 자리 5개 = 5칸 × 1층 (RM1-01-1 ~ RM1-05-1)
--     지금 위치가 「방」인 품목은 RM1-01-1 로 옮긴다 → 그 뒤 팔레트별로 고쳐 넣으면 된다
--
--   ■ 먼저 아래 「미리보기」 여섯 개를 돌려 결과를 본다
--     1) pm_rack 컬럼에 code · zone · side · rows_cnt · levels_cnt · grid_x · grid_y · grid_w · grid_h · sort_no · memo 가 다 있는지
--     2) pm_rack · pm_floor_object 에 걸린 검사(check) 조건 — 「방」 · 면 이름(앞/오른쪽/뒤/왼쪽)이 막힐 수 있다
--     3) 배치 저장 함수(pm_save_layout)가 시설물 종류를 따로 거르는지 — 거르면 넣은 뒤 「배치 저장」이 실패한다
--     4) M1 자리
--     5) 「방」 비슷한 위치 글자들 — 정확히 「방」 인 것만 옮긴다. 다른 표기(예: 1구역방)가 보이면 알려 주면 넣는다
--     6) 사용 칸 세는 함수(pm_rack_usage) — 층을 한 자리로만 읽으면 MV 10층 칸이 안 세진다
--     → 걸리는 게 있으면 결과를 알려 주면 맞춰 고친다
--   ■ 그다음 BEGIN ~ COMMIT 을 통째로 돌린다. 하나라도 틀리면 전부 취소된다 (반만 들어가는 일 없음)
--   ■ 자리는 M1 랙 오른쪽에 대략 놓는다 → 배치도 「편집」에서 끌어서 실제 자리로 옮기고 저장
--   ■ 이미 같은 코드가 있으면 그 줄은 건너뛴다 (다시 돌려도 두 번 안 들어감)
--   ■ 랙 담당(pm_rack_owner)은 넣지 않는다 — 순환실사에 넣으려면 담당 화면에서 지정

-- ── 미리보기 ─────────────────────────────────────────────
select column_name, data_type, is_nullable, column_default
  from information_schema.columns
 where table_schema = 'public' and table_name = 'pm_rack' order by ordinal_position;

select conrelid::regclass as tbl, conname, pg_get_constraintdef(oid)
  from pg_constraint
 where conrelid in ('public.pm_rack'::regclass, 'public.pm_floor_object'::regclass) and contype = 'c';

select pg_get_functiondef(p.oid) from pg_proc p where p.proname = 'pm_save_layout';

select code, grid_x, grid_y, grid_w, grid_h from pm_rack where code = 'M1';

select location, count(*) from inventory where location like '%방%' group by location order by 2 desc;

-- 6) 사용 칸 세는 함수 — 층 10(두 자리)도 세는지 (MV 는 10층)
select pg_get_functiondef(p.oid) from pg_proc p where p.proname = 'pm_rack_usage';

-- ── 반영 ─────────────────────────────────────────────────
begin;

-- 랙 5개. 대차는 바닥 6×4 격자에 4면을 두르고, RM1 은 그 아래.
--   묶음 전체(10×9 격자)가 배치도(80×62) 밖으로 나가지 않게 맞춘다
with m1 as (
  select coalesce((select grid_x + grid_w + 3 from pm_rack where code = 'M1'), 40) as x,
         coalesce((select grid_y from pm_rack where code = 'M1'), 30) as y,
         coalesce((select max(sort_no) from pm_rack), 0) as s
), rows(code, zone, side, rows_cnt, levels_cnt, dx, dy, w, h, k, memo) as (
  values
    ('MV1', '이동식', '앞',     5, 10, 1, 0, 4, 1, 1, '2번 자리 이동식 랙 — LUG 류 · 아래 단 1~5층 · 위 단 6~10층'),
    ('MV2', '이동식', '오른쪽', 5, 10, 5, 1, 1, 2, 2, '2번 자리 이동식 랙 — LUG 류 · 아래 단 1~5층 · 위 단 6~10층'),
    ('MV3', '이동식', '뒤',     5, 10, 1, 3, 4, 1, 3, '2번 자리 이동식 랙 — LUG 류 · 아래 단 1~5층 · 위 단 6~10층'),
    ('MV4', '이동식', '왼쪽',   5, 10, 0, 1, 1, 2, 4, '2번 자리 이동식 랙 — LUG 류 · 아래 단 1~5층 · 위 단 6~10층'),
    ('RM1', '1구역 방', '',     5,  1, 1, 7, 8, 2, 5, '1구역 방 팔레트 자리 5개 (칸 = 팔레트)')
)
insert into pm_rack (code, zone, side, rows_cnt, levels_cnt, grid_x, grid_y, grid_w, grid_h, sort_no, memo)
select r.code, r.zone, r.side, r.rows_cnt, r.levels_cnt,
       greatest(0, least(m1.x, 80 - 10)) + r.dx, greatest(0, least(m1.y, 62 - 9)) + r.dy,
       r.w, r.h, m1.s + r.k, r.memo
  from rows r cross join m1
 where not exists (select 1 from pm_rack p where p.code = r.code);

-- 방 그림 — RM1 둘레 (편집에서 크기 · 자리 맞춤)
insert into pm_floor_object (kind, label, grid_x, grid_y, grid_w, grid_h)
select '방', '1구역 방', least(greatest(0, p.grid_x - 2), 80 - 12), least(greatest(0, p.grid_y - 2), 62 - 6), 12, 6
  from pm_rack p
 where p.code = 'RM1'
   and not exists (select 1 from pm_floor_object o where o.kind = '방' and o.label = '1구역 방');

-- 위치 「방」 → RM1-01-1 (본 칸 · 보조 칸)
update inventory set location = 'RM1-01-1' where trim(location) = '방';
do $$ begin
  if to_regclass('public.pm_cell_aux') is not null then
    execute $q$update pm_cell_aux set location = 'RM1-01-1' where trim(location) = '방'$q$;
  end if;
end $$;

-- 확인 — 랙 5줄 · 방 1줄 · RM1-01-1 품목
select code, zone, side, rows_cnt, levels_cnt, grid_x, grid_y, grid_w, grid_h, sort_no
  from pm_rack where code in ('MV1','MV2','MV3','MV4','RM1') order by sort_no;
select id, kind, label, grid_x, grid_y, grid_w, grid_h from pm_floor_object where kind = '방';
select i.std_code, v.qty, v.location from inventory v join items i on i.id = v.item_id where v.location = 'RM1-01-1';

commit;
