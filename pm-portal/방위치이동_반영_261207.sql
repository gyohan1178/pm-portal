-- 1구역 방 · RM1 을 아래 벽 밖(교한 12/7 노란 표시 자리)으로 옮김 — 반영 (v4.306.1)
--   ⚠ 화면 v4.306.1(격자 세로 70) 배포 뒤에 돌린다. 그 전 화면은 세로 62 까지만 그려 잘린다
--   방 : 가로 47~79 · 세로 60~68 (12/7 그림 기준 대략 — 편집에서 맞춤)
--   RM1: 방 안 팔레트 5자리 한 줄 (가로 10 · 세로 3)
begin;
update pm_floor_object set grid_x = 47, grid_y = 60, grid_w = 33, grid_h = 9 where id = 264 and kind = '방';
update pm_rack         set grid_x = 52, grid_y = 63, grid_w = 10, grid_h = 3 where code = 'RM1';
select id, kind, label, grid_x, grid_y, grid_w, grid_h from pm_floor_object where id = 264;
select code, grid_x, grid_y, grid_w, grid_h from pm_rack where code = 'RM1';
commit;
