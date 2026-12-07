-- 이동식 랙(2번 자리) 4면 MV1~MV4 · 1구역 방 선반 RM1 · 방 그림 — 반영 (v4.305.0, 2026-12-07 교한 요청)
--
--   ■ 먼저 아래 「미리보기」 네 개만 돌려 결과를 본다
--     1) pm_rack 컬럼에 code · zone · side · rows_cnt · levels_cnt · grid_x · grid_y · grid_w · grid_h · sort_no · memo 가 다 있는지
--     2) pm_rack · pm_floor_object 에 걸린 검사(check) 조건 — 「방」 · 면 이름(앞/오른쪽/뒤/왼쪽)이 막힐 수 있다
--     3) 배치 저장 함수(pm_save_layout)가 시설물 종류를 따로 거르는지 — 거르면 넣은 뒤 「배치 저장」이 실패한다
--     → 셋 중 걸리는 게 있으면 결과를 알려 주면 맞춰 고친다
--   ■ 그다음 BEGIN ~ COMMIT 을 통째로 돌린다. 하나라도 틀리면 전부 취소된다 (반만 들어가는 일 없음)
--   ■ 칸 · 층 수는 아래 숫자를 현장에 맞게 바꿔서 돌린다
--       MV1~MV4 : 4칸 × 4층 (면마다 다르면 줄마다 고친다)
--       RM1     : 1칸 × 1층 (방 안에 선반이 있으면 선반 칸 · 층 수로)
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

-- M1 자리 (새 랙은 이 오른쪽에 놓인다 — 격자 80×62 밖으로 나가지 않게 아래에서 맞춘다)
select code, grid_x, grid_y, grid_w, grid_h from pm_rack where code = 'M1';

-- ── 반영 ─────────────────────────────────────────────────
begin;

with m1 as (
  -- 기준: M1 랙 오른쪽. M1 이 없으면 격자 (40, 30)
  select coalesce((select grid_x + grid_w + 3 from pm_rack where code = 'M1'), 40) as x,
         coalesce((select grid_y from pm_rack where code = 'M1'), 30) as y,
         coalesce((select max(sort_no) from pm_rack), 0) as s
), rows(code, zone, side, rows_cnt, levels_cnt, dx, dy, w, h, k, memo) as (
  values
    ('MV1', '이동식', '앞',     4, 4, 2, 0, 6, 2, 1, '2번 자리 이동식 랙 — LUG 류'),
    ('MV2', '이동식', '오른쪽', 4, 4, 8, 2, 2, 6, 2, '2번 자리 이동식 랙 — LUG 류'),
    ('MV3', '이동식', '뒤',     4, 4, 2, 8, 6, 2, 3, '2번 자리 이동식 랙 — LUG 류'),
    ('MV4', '이동식', '왼쪽',   4, 4, 0, 2, 2, 6, 4, '2번 자리 이동식 랙 — LUG 류'),
    ('RM1', '1구역 방', '',     1, 1, 2, 15, 4, 2, 5, '1구역 방 안')
)
insert into pm_rack (code, zone, side, rows_cnt, levels_cnt, grid_x, grid_y, grid_w, grid_h, sort_no, memo)
select r.code, r.zone, r.side, r.rows_cnt, r.levels_cnt,
       greatest(0, least(m1.x, 80 - 10) + r.dx), greatest(0, least(m1.y, 62 - 17) + r.dy),   -- 묶음 전체(10×17)가 격자 안에
       r.w, r.h, m1.s + r.k, r.memo
  from rows r cross join m1
 where not exists (select 1 from pm_rack p where p.code = r.code);

-- 방 그림 — RM1 둘레 (편집에서 크기 · 자리 맞춤)
insert into pm_floor_object (kind, label, grid_x, grid_y, grid_w, grid_h)
select '방', '1구역 방', least(greatest(0, p.grid_x - 2), 80 - 12), least(greatest(0, p.grid_y - 2), 62 - 8), 12, 8
  from pm_rack p
 where p.code = 'RM1'
   and not exists (select 1 from pm_floor_object o where o.kind = '방' and o.label = '1구역 방');

-- 확인 — 5줄 + 방 1줄이 보여야 한다
select code, zone, side, rows_cnt, levels_cnt, grid_x, grid_y, grid_w, grid_h, sort_no
  from pm_rack where code in ('MV1','MV2','MV3','MV4','RM1') order by sort_no;
select id, kind, label, grid_x, grid_y, grid_w, grid_h from pm_floor_object where kind = '방';

commit;
