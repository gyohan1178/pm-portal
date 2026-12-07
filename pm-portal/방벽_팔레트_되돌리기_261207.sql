-- 1구역 방 벽 · RM1 팔레트 넓게 — 되돌리기 (v4.306.3, 2026-12-07)
--   반영에서 넣은 방 벽 기둥 3개를 지우고, RM1 을 앞 자리(가로 52 · 세로 63 · 10×3)로
begin;
delete from pm_floor_object
 where kind = '기둥'
   and (grid_x, grid_y, grid_w, grid_h) in ((47, 60, 1, 9), (79, 60, 1, 9), (47, 68, 33, 1));
update pm_rack set grid_x = 52, grid_y = 63, grid_w = 10, grid_h = 3 where code = 'RM1';
commit;
