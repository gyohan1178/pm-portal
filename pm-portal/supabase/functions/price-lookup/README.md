# 시세 보기 — 처음 한 번 설정 (v4.265.0)

포털 「구매 › 단가 등록 · 이력 › 시세 보기」에서 온라인 쇼핑몰의 지금 단가 · 재고 · 납기를 조회합니다 (조회만 · 저장 안 함).
키를 넣은 업체만 조회됩니다. 하나씩 넣어도 됩니다.

## ① 키 받기 — 업체 사이트에서 직접 (값은 아래 ③ 에만 넣고 다른 곳에 붙이지 않기)
| 업체 | 어디서 | 시크릿 이름 |
|---|---|---|
| 디지키 | developer.digikey.com → Organization · Production App 만들기 → Product Information V4 선택 | `DIGIKEY_CLIENT_ID` `DIGIKEY_CLIENT_SECRET` (계정번호를 요구하면 `DIGIKEY_ACCOUNT_ID`) |
| 마우저 | mouser.com → API → Search API 키 신청 | `MOUSER_API_KEY` |
| 엘리먼트14 | partner.element14.com → Product Search API 키 신청 | `ELEMENT14_API_KEY` |
| OnlineComponents | 계정 → API Access | `OLC_API_NAME` `OLC_API_KEY` |
| Arrow | developers.arrow.com → Request API Key (Pricing & Availability, 무료 · Order API 키는 필요 없음) | `ARROW_LOGIN` `ARROW_API_KEY` |
| McMaster | eprocurement@mcmaster.com 으로 API 신청 (help: mcmaster.com/help/api) → 승인되면 인증서 · 암호 | `MCMASTER_USER` `MCMASTER_PASSWORD` `MCMASTER_CERT` `MCMASTER_KEY` |

McMaster 인증서가 .pfx 로 오면 PEM 두 개로 바꾼다 (Git Bash, 인증서 암호를 물음 — 오래된 형식이라 실패하면 `-legacy` 를 붙임):
`winpty openssl pkcs12 -in 받은파일.pfx -clcerts -nokeys -out cert.pem` → cert.pem 글 전체를 `MCMASTER_CERT`
`winpty openssl pkcs12 -in 받은파일.pfx -nocerts -nodes -out key.pem` → key.pem 글 전체를 `MCMASTER_KEY` (넣은 뒤 두 파일은 지운다 · 저장소 폴더 안에 두지 않는다)

## ② Supabase → Edge Functions → Deploy a new function → Via Editor
이름 `price-lookup` → 이 폴더 `index.ts` 내용을 그대로 붙여 넣고 Deploy (Verify JWT 는 켠 채로)

## ③ Edge Functions → Secrets 에 ① 의 이름으로 값 넣기
넣은 뒤 화면을 새로고침하면 그 업체가 🟢 로 바뀝니다.

## 알아둘 것
- 쓸 수 있는 사람: 관리자 · 부서 「구매자재」 편집 계정
- 하루 조회 한도: 디지키 1,000 · 마우저 1,000 (마우저는 분당 30 이라 30품목에 1분쯤)
- 키 없이 만든 것이라 실제 응답으로는 아직 못 돌려 봄 — 키를 넣고 품번 2~3개로 먼저 확인
