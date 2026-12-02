# 휴대폰 알림 — 처음 한 번 설정 (v4.272.0)

할 일을 맡겼을 때 · 일정 등록/변경/취소 · 시간을 적은 일정과 할 일 「n분 전」(기본 10분)을 각자 폰 잠금화면에 띄웁니다.
순서: ① SQL 실행 → ② 서버 함수 올리기 → ③ 폰에서 켜기. **따로 넣을 키는 없습니다** (알림 키는 함수가 처음 불릴 때 스스로 만들어 DB 에 둡니다).

## ① SQL Editor — `휴대폰알림_반영_261202.sql` 실행
- 표 4개(pm_push_subs · queue · reminded · conf) · 트리거 · 1분 예약 `pm_push_tick` · 할 일 「알림」 칸(remind_min)
- 마지막 줄 확인: tables 4 · cron 1 · remind_col 1
- 되돌리기: `휴대폰알림_되돌리기_261202.sql`

## ② Supabase → Edge Functions
1. **Deploy a new function → Via Editor** → 이름 `push-send` → 이 폴더 `index.ts` 를 그대로 붙여 넣고 Deploy
2. 함수 → Details → **Verify JWT 끄기** — 1분 예약 호출에는 로그인 토큰이 없어서 (함수 안에서 x-cron-key · 로그인을 직접 확인함)

## ③ 폰에서
- 안드로이드: 크롬으로 포털 → 아래에서 뜨는 「알림 켜기」 → 허용 → 「알림이 켜졌습니다」 시험 알림
- 아이폰: 사파리 공유 ⬆ → 홈 화면에 추가 → 홈 화면 아이콘으로 열기 → 「알림 켜기」 (iOS 16.4 이상)
- PC: 설정(⚙) → 🔔 휴대폰 알림 → 「이 기기에서 알림 켜기」

## 알아둘 것
- SQL 편집기에서 바꾼 할 일은 알림을 안 보냅니다 (사람이 화면에서 바꾼 것만)
- 내가 만든 · 내가 맡긴 것은 나에게 안 옵니다. 「n분 전」은 만든 사람에게도 옵니다
- 보내지 못한 것은 2분 뒤 다시 (최대 3번) · 유효 시간(맡김·일정 하루, n분 전은 그 시각+5분)이 지나면 버립니다
- 폰에서 지워진 구독(410)은 자동으로 빠지고, 20번 넘게 실패한 기기도 뺍니다
- 확인: `select id, user_id, title, sent_at, result from pm_push_queue order by id desc limit 20;`
- 예약이 함수를 못 부르면(Verify JWT 가 켜져 401): `select status_code, created from net._http_response order by id desc limit 5;` — 401 이면 ②-2 를 다시 확인
