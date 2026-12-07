-- 1구역 방 · RM1 자리 되돌리기 — 처음 넣은 자리(M1 오른쪽 아래)로 (v4.306.1)
begin;
update pm_floor_object set grid_x = 52, grid_y = 38, grid_w = 12, grid_h = 6 where id = 264 and kind = '방';
update pm_rack         set grid_x = 54, grid_y = 40, grid_w = 8,  grid_h = 2 where code = 'RM1';
commit;
