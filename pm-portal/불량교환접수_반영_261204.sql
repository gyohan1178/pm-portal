-- 자재요청 불량 · 파손 교환 접수 (v4.298.0 · 남기문 대리 건의서 2026-12-04)
--   교한이 Supabase SQL Editor 에서 실행. 되돌리기: 불량교환접수_되돌리기_261204.sql
--
--   1) pm_material_request 에 교환 칸 추가 (ex_ 로 시작) — 기존 칸 · 기존 함수는 건드리지 않음
--   2) 사진 저장 공간 pm-defect-photos (비공개 · 장당 2MB 까지 · jpg/png/webp) — 포털 사용자(pm_is_member)만 올리고 봄
--      화면이 올리기 전에 긴 변 1600px JPEG 로 줄여서 장당 약 0.3MB
--   3) pm_request_create_ex — 교환 접수 한 줄: 기존 pm_request_create 로 등록(알림 · 검사 그대로) →
--      같은 거래 안에서 번호를 EX-YYMMDD-NN 으로 바꾸고 유형 · 사진을 붙인다. 사진 0장 · 품목 2줄 이상이면 거절
--   4) pm_defect_list — 교환 접수 목록 (목록 배지 · 불량접수현황 · A/S 요청서). 수신 업체 = 정한 업체 또는 기준코드 구매처
--   5) pm_defect_save — 수신 업체 · 처리 결과(교환 · 수리 · 폐기) · 처리 수량 · 처리일 · 메모. 편집 권한(pm_can_edit)만
--   AI 연결 토큰(client_id)은 쓰기 거절 (원래 읽기 전용 거래 + 함수에서 한 번 더)
--   두 번 돌려도 그대로 (if not exists · or replace · 정책은 지우고 다시)

begin;

-- 1) 교환 칸
alter table public.pm_material_request
  add column if not exists ex_type      text,                       -- 불량 · 파손 (null = 일반 요청)
  add column if not exists ex_photos    text[] not null default '{}', -- 사진 경로 (pm-defect-photos 안)
  add column if not exists ex_vendor_id uuid,                       -- A/S 요청서 수신 업체 (비우면 기준코드 구매처)
  add column if not exists ex_result    text,                       -- 교환 · 수리 · 폐기
  add column if not exists ex_done_qty  numeric not null default 0,  -- 처리 끝난 수량 (미결 = 요청 수량 - 이것)
  add column if not exists ex_done_date date,
  add column if not exists ex_memo      text,
  add column if not exists ex_by        text,
  add column if not exists ex_at        timestamptz;

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'pm_mr_ex_type_chk') then
    alter table public.pm_material_request add constraint pm_mr_ex_type_chk check (ex_type is null or ex_type in ('불량', '파손'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'pm_mr_ex_result_chk') then
    alter table public.pm_material_request add constraint pm_mr_ex_result_chk check (ex_result is null or ex_result in ('교환', '수리', '폐기'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'pm_mr_ex_vendor_fk') then
    alter table public.pm_material_request add constraint pm_mr_ex_vendor_fk foreign key (ex_vendor_id) references public.vendors(id) on delete set null;
  end if;
end $$;
create index if not exists pm_mr_ex_type_idx on public.pm_material_request (created_at desc) where ex_type is not null;

-- 2) 사진 저장 공간 (비공개)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('pm-defect-photos', 'pm-defect-photos', false, 2097152, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists pm_defect_photo_select on storage.objects;
drop policy if exists pm_defect_photo_insert on storage.objects;
create policy pm_defect_photo_select on storage.objects for select to authenticated
  using (bucket_id = 'pm-defect-photos' and (select public.pm_is_member()));
create policy pm_defect_photo_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'pm-defect-photos' and (select public.pm_is_member()));
-- 고치기 · 지우기 정책은 두지 않음 — 접수에 붙은 사진은 그대로 남는다

-- 3) 교환 접수
create or replace function public.pm_request_create_ex(p_row jsonb, p_type text, p_photos text[])
returns text
language plpgsql security definer
set search_path to 'public'
as $function$
declare
  v_day text := to_char(now() at time zone 'Asia/Seoul', 'YYMMDD');
  v_n int; v_no text; v_cnt int; v_ph int := coalesce(array_length(p_photos, 1), 0);
begin
  if coalesce((select auth.jwt()) ->> 'client_id', '') <> '' then raise exception 'AI 연결로는 접수할 수 없습니다'; end if;
  if not (select public.pm_is_member()) then raise exception '포털 사용자만 접수할 수 있습니다'; end if;
  if p_type is null or p_type not in ('불량', '파손') then raise exception '교환 유형은 불량 · 파손 중 하나입니다'; end if;
  if v_ph < 1 then raise exception '불량·파손 부위 사진을 첨부해 주세요'; end if;
  if v_ph > 5 then raise exception '사진은 5장까지입니다'; end if;
  if jsonb_typeof(p_row) is distinct from 'object' then raise exception '교환 접수는 품목 한 줄씩입니다'; end if;
  if (select count(distinct o.name) from storage.objects o where o.bucket_id = 'pm-defect-photos' and o.name = any(p_photos)) <> v_ph then
    raise exception '사진 올리기가 끝나지 않았습니다 — 다시 등록해 주세요';
  end if;

  perform pg_advisory_xact_lock(hashtext('pm_ex_req_no'));
  select coalesce(max((substring(req_no from '^EX-' || v_day || '-([0-9]+)$'))::int), 0) + 1 into v_n
    from public.pm_material_request where req_no like 'EX-' || v_day || '-%';
  v_no := 'EX-' || v_day || '-' || lpad(v_n::text, greatest(2, length(v_n::text)), '0');   -- 100건 넘어도 안 잘림

  perform public.pm_request_create(jsonb_build_array(p_row));   -- 기존 등록 그대로 (검사 · 알림)

  -- 방금 이 거래에서 넣은 줄만 — xmin = 지금 거래, 또는 created_at = 이 거래 시작 시각(now()). 1줄이 아니면 통째로 취소
  update public.pm_material_request
     set req_no = v_no, ex_type = p_type, ex_photos = p_photos
   where ex_type is null and created_at >= now() - interval '10 minutes'
     and (xmin = pg_current_xact_id()::xid or created_at = now());
  get diagnostics v_cnt = row_count;
  if v_cnt <> 1 then raise exception '교환 접수 실패 — 등록된 줄이 %줄입니다 (1줄이어야 함)', v_cnt; end if;
  return v_no;
end $function$;
revoke all on function public.pm_request_create_ex(jsonb, text, text[]) from public, anon;
grant execute on function public.pm_request_create_ex(jsonb, text, text[]) to authenticated;

-- 4) 교환 접수 목록
create or replace function public.pm_defect_list(p_days int default 365)
returns table (
  id bigint, req_no text, ex_type text, status text, created_at timestamptz, requester text, check_dept text, customer_code text,
  item_id uuid, std_code text, item_name text, maker text, maker_code text, qty numeric, unit text, issued_qty numeric,
  purpose text, reason text, ex_photos text[], vendor_id uuid, vendor_name text, vendor_is_set boolean,
  ex_result text, ex_done_qty numeric, ex_done_date date, ex_memo text, ex_by text, ex_at timestamptz
)
language sql stable security definer
set search_path to 'public'
as $function$
  select r.id, r.req_no, r.ex_type, r.status, r.created_at,
         coalesce(nullif(btrim(r.requester_name), ''), r.requester), r.check_dept, r.customer_code,
         r.item_id, coalesce(r.std_code, i.std_code), coalesce(r.item_name, i.name),
         coalesce(nullif(r.maker, ''), i.manufacturer), coalesce(nullif(r.maker_code, ''), i.manufacturer_code),
         r.qty, r.unit, coalesce(r.issued_qty, 0), r.purpose, r.reason, r.ex_photos,
         coalesce(r.ex_vendor_id, i.vendor_id), v.name, r.ex_vendor_id is not null,
         r.ex_result, r.ex_done_qty, r.ex_done_date, r.ex_memo, r.ex_by, r.ex_at
    from public.pm_material_request r
    left join public.items i on i.id = r.item_id
    left join public.vendors v on v.id = coalesce(r.ex_vendor_id, i.vendor_id)
   where (select public.pm_is_member())
     and r.ex_type is not null
     and r.created_at >= now() - make_interval(days => greatest(coalesce(p_days, 365), 1))
   order by r.created_at desc
$function$;
revoke all on function public.pm_defect_list(int) from public, anon;
grant execute on function public.pm_defect_list(int) to authenticated;

-- 5) 처리 결과 · 수신 업체
create or replace function public.pm_defect_save(p_id bigint, p_vendor_id uuid, p_result text, p_done_qty numeric, p_done_date date, p_memo text)
returns void
language plpgsql security definer
set search_path to 'public'
as $function$
declare r public.pm_material_request; v_by text;
begin
  if coalesce((select auth.jwt()) ->> 'client_id', '') <> '' then raise exception 'AI 연결로는 고칠 수 없습니다'; end if;
  if not (select public.pm_can_edit()) then raise exception '편집 권한이 있어야 처리 결과를 적을 수 있습니다'; end if;
  select * into r from public.pm_material_request where id = p_id and ex_type is not null for update;
  if not found then raise exception '교환 접수 건을 찾지 못했습니다'; end if;
  if p_result is not null and p_result not in ('교환', '수리', '폐기') then raise exception '처리 결과는 교환 · 수리 · 폐기 중 하나입니다'; end if;
  if coalesce(p_done_qty, 0) < 0 or coalesce(p_done_qty, 0) > coalesce(r.qty, 0) then raise exception '처리 수량은 0 ~ % 사이입니다', r.qty; end if;
  if coalesce(p_done_qty, 0) > 0 and p_result is null then raise exception '처리 수량이 있으면 처리 결과(교환 · 수리 · 폐기)를 골라 주세요'; end if;
  select coalesce(nullif(btrim(p.name), ''), p.email) into v_by from public.pm_profiles p where p.id = auth.uid();
  update public.pm_material_request
     set ex_vendor_id = p_vendor_id, ex_result = p_result, ex_done_qty = coalesce(p_done_qty, 0),
         ex_done_date = p_done_date, ex_memo = nullif(btrim(coalesce(p_memo, '')), ''),
         ex_by = coalesce(v_by, '알 수 없음'), ex_at = now()
   where id = p_id;
end $function$;
revoke all on function public.pm_defect_save(bigint, uuid, text, numeric, date, text) from public, anon;
grant execute on function public.pm_defect_save(bigint, uuid, text, numeric, date, text) to authenticated;

commit;

-- 확인 (읽기만) — 저장 공간 정책 중 버킷을 가리지 않는 넓은 읽기 정책이 있으면 「넓은_읽기」에 이름이 나온다 (있으면 Claude 에게)
select (select count(*) from information_schema.columns where table_name = 'pm_material_request' and column_name like 'ex\_%') as 교환칸,
       (select public from storage.buckets where id = 'pm-defect-photos') as 공개여부,
       (select count(*) from pg_proc where proname in ('pm_request_create_ex', 'pm_defect_list', 'pm_defect_save')) as 함수,
       (select string_agg(policyname, ', ') from pg_policies
         where schemaname = 'storage' and tablename = 'objects' and cmd in ('SELECT', 'ALL') and permissive = 'PERMISSIVE'
           and coalesce(qual, '') not like '%bucket_id%') as 넓은_읽기;
