-- 자재요청 불량 · 파손 교환 접수 되돌리기 (v4.298.0)
--   반영: 불량교환접수_반영_261204.sql
--   교환 칸을 지우기 전에 pm_material_request_ex_bak_261204 에 복사해 둔다 (id · 번호 · 유형 · 사진 · 처리 결과)
--   교환으로 접수된 요청 줄 자체는 지우지 않는다 — 번호 EX-… 그대로 일반 요청처럼 남음
--   사진 저장 공간(pm-defect-photos)과 사진 파일은 남겨 둔다 (정책만 걷어 아무도 못 봄).
--     완전히 지우려면 Supabase → Storage → pm-defect-photos 에서 비운 뒤 버킷 삭제
--   화면은 함수가 없으면 「교환 접수는 SQL 반영 전」으로 안내하고 일반 요청은 그대로 돈다.

begin;

do $$
begin
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'pm_material_request' and column_name = 'ex_type') then
    execute 'drop table if exists public.pm_material_request_ex_bak_261204';
    execute 'create table public.pm_material_request_ex_bak_261204 as
               select id, req_no, ex_type, ex_photos, ex_vendor_id, ex_result, ex_done_qty, ex_done_date, ex_memo, ex_by, ex_at
                 from public.pm_material_request where ex_type is not null';
    execute 'revoke all on table public.pm_material_request_ex_bak_261204 from anon, authenticated';
  end if;
end $$;

drop function if exists public.pm_request_create_ex(jsonb, text, text[]);
drop function if exists public.pm_defect_list(int);
drop function if exists public.pm_defect_save(bigint, uuid, text, numeric, date, text);

drop policy if exists pm_defect_photo_select on storage.objects;
drop policy if exists pm_defect_photo_insert on storage.objects;

drop index if exists public.pm_mr_ex_type_idx;
alter table public.pm_material_request
  drop constraint if exists pm_mr_ex_type_chk,
  drop constraint if exists pm_mr_ex_result_chk,
  drop constraint if exists pm_mr_ex_vendor_fk,
  drop column if exists ex_type, drop column if exists ex_photos, drop column if exists ex_vendor_id,
  drop column if exists ex_result, drop column if exists ex_done_qty, drop column if exists ex_done_date,
  drop column if exists ex_memo, drop column if exists ex_by, drop column if exists ex_at;

commit;

-- 확인
select (select count(*) from information_schema.columns where table_name = 'pm_material_request' and column_name like 'ex\_%') as 교환칸_남음,
       (select count(*) from pg_proc where proname in ('pm_request_create_ex', 'pm_defect_list', 'pm_defect_save')) as 함수_남음,
       to_regclass('public.pm_material_request_ex_bak_261204') as 복사본;
