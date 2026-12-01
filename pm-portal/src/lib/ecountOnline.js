// 인터넷구매 거래처 (v4.257.0 · 2026-11-27 교한 기준)
//   MCMASTERCARR · ONLINECOMPONENT · TME · ARROW(2026-12-01 추가) 는 이카운트에 제 이름의 거래처가 없고 「인터넷구매」(12395) 계정을 쓴다.
//   비고(메모)에는 「구매처 / 법인카드 / 고객사」 — 지난 발주서와 같은 모양 (mcmastercarr / 법인카드 / 엑셀리스)
//   ⚠ 업체에 이카운트 코드를 따로 넣으면 그 코드가 먼저다
export const ONLINE_CODE = '12395'
const s = (v) => (v == null ? '' : String(v).trim())
const ONLINE = /^(mcmastercarr|onlinecomponents?|tme|arrow)$/
export const isOnlineVendor = (v) => !s(v?.ecount_code) && ONLINE.test(s(v?.name).toLowerCase().replace(/[^a-z0-9]/g, ''))
export const ecountCodeOf = (v) => s(v?.ecount_code) || (isOnlineVendor(v) ? ONLINE_CODE : '')
export const onlineMemo = (v, cust) => (isOnlineVendor(v) ? [s(v.name).toLowerCase(), '법인카드', s(cust)].filter(Boolean).join(' / ') : '')
// 비고에 쓰는 고객사 이름 — AXCELIS 는 「엑셀리스」(지난 발주서), 그 밖은 포털 고객사 이름 그대로
export const memoCust = (cs) => (/^ax$/i.test(s(cs?.code)) ? '엑셀리스' : s(cs?.name))
