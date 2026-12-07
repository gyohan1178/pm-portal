-- 1구역 방 벽 · RM1 팔레트 넓게 — 반영 (v4.306.3, 2026-12-07 교한 요청)
--   ⚠ 화면 v4.306.3 배포 뒤에 돌린다
--   방 벽 : 건물 벽과 같은 「기둥」 3개 (왼쪽 · 오른쪽 · 아래). 위쪽은 이미 있는 건물 아래 벽(세로 59)
--   RM1  : 방 안을 가로로 넓게 (가로 49~76 · 세로 63~65) — 팔레트 1~5 가 서쪽 끝부터 고르게 놓인다
--   이미 같은 자리에 기둥이 있으면 다시 넣지 않는다
begin;
insert into pm_floor_object (kind, label, grid_x, grid_y, grid_w, grid_h)
select v.kind, v.label, v.x, v.y, v.w, v.h
  from (values ('기둥', '기둥', 47, 60,  1, 9),
               ('기둥', '기둥', 79, 60,  1, 9),
               ('기둥', '기둥', 47, 68, 33, 1)) v(kind, label, x, y, w, h)
 where not exists (select 1 from pm_floor_object o
                    where o.kind = v.kind and o.grid_x = v.x and o.grid_y = v.y and o.grid_w = v.w and o.grid_h = v.h);
update pm_rack set grid_x = 49, grid_y = 63, grid_w = 28, grid_h = 3 where code = 'RM1';
select id, kind, label, grid_x, grid_y, grid_w, grid_h from pm_floor_object where grid_y >= 59 order by id;
select code, grid_x, grid_y, grid_w, grid_h from pm_rack where code = 'RM1';
commit;
