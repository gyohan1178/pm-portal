// 시세 보기 — 온라인 쇼핑몰 단가 · 재고 · 납기 (v4.265.0)
//   서버 함수 price-lookup 이 조회한다 (키는 서버에만). 업체 약관 때문에 결과는 저장 · 엑셀 내보내기를 하지 않는다 — 화면을 닫으면 사라진다.
import { supabase } from './supabase'

export const VENDORS = [
  { id: 'digikey', name: '디지키', full: 'DigiKey', gap: 550 },
  { id: 'mouser', name: '마우저', full: 'Mouser', gap: 2100 },
  { id: 'olc', name: 'OnlineComponents', full: 'OnlineComponents.com', gap: 650 },
  { id: 'arrow', name: 'Arrow', full: 'Arrow (Arrow.com · Verical)', gap: 250 },
  { id: 'element14', name: '엘리먼트14', full: 'element14 (Farnell)', gap: 600 },
]
export const MC = { id: 'mcmaster', name: 'McMaster', full: 'McMaster-Carr', gap: 400 }
// McMaster 품번인가 — 제조사가 McMaster 이거나, 제조사가 비었고 품번 모양이 맞을 때 (92949A108). 이 품번은 McMaster 만, 그 밖은 나머지 업체만 조회
export const isMc = (r) => /mc\s*-?master/i.test(r.mfr || '') || (!String(r.mfr || '').trim() && /^\d{5}[A-Z]\d{3}$/i.test(String(r.mpn || '').trim()))
// 키 받는 곳 · 넣을 이름 (화면 「키 연결」)
export const SECRETS_URL = 'https://supabase.com/dashboard/project/zlmdxxginskguqqitsbp/functions/secrets'
export const KEYS = [
  { id: 'digikey', url: 'https://developer.digikey.com/', names: ['DIGIKEY_CLIENT_ID', 'DIGIKEY_CLIENT_SECRET'], how: '가입 → Organizations 만들기 → Production Apps → Create Production App (Product Information V4) → 앱 이름을 누르면 Client ID · Secret' },
  { id: 'mouser', url: 'https://www.mouser.com/api-search/', names: ['MOUSER_API_KEY'], how: 'My Mouser 로그인 → Search API 신청 → 키가 메일로 옴' },
  { id: 'olc', url: 'https://www.onlinecomponents.com/en/gettingstarted/', names: ['OLC_API_NAME', 'OLC_API_KEY'], how: '로그인 → My Profile → API Access and Services → production 키 (API 이름도 같이 확인 · 승인에 며칠 걸릴 수 있음)' },
  { id: 'arrow', url: 'https://developers.arrow.com/api/index.php/site/page?view=requestAPIKey', names: ['ARROW_LOGIN', 'ARROW_API_KEY'], how: 'Request API Key 양식 (Pricing & Availability · 무료) → login 과 키가 메일로 옴. Order API 키는 필요 없음' },
  { id: 'element14', url: 'https://partner.element14.com/member/register', names: ['ELEMENT14_API_KEY'], how: '가입(Asia Pacific) → 메일 확인 → Apps 등록 → My Keys 의 키' },
  { id: 'mcmaster', url: 'https://www.mcmaster.com/help/api/', names: ['MCMASTER_USER', 'MCMASTER_PASSWORD', 'MCMASTER_CERT', 'MCMASTER_KEY'], how: 'eprocurement@mcmaster.com 으로 신청 → 승인되면 인증서와 암호를 받음 → 인증서를 PEM 두 개(CERT · KEY)로 바꿔 넣기' },
]
export const MAX_PARTS = 30
// 원화로 볼 때 — 평균 환율 · 관세 운임 몫 (2026-12-01 교한 기준)
export const DEF_RATE = 1350
export const DEF_ADD = 20       // 달러로 오는 업체 — 관세 · 운임 %
export const DEF_ADD_KRW = 8    // 원화로 오는 업체 — 관세 %

async function call(body) {
  const { data, error } = await supabase.functions.invoke('price-lookup', { body })
  if (error) {
    let msg = error.message
    try { const j = await error.context?.json?.(); if (j?.error) msg = j.error } catch { /* 그대로 */ }
    if (/Failed to send|not found|404/i.test(msg)) { const e = new Error('서버 함수를 부르지 못했습니다 (아직 안 올렸거나 네트워크 문제)'); e.noFn = true; throw e }
    throw new Error(msg)
  }
  if (data?.error) throw new Error(data.error)
  return data
}
export const priceStatus = async () => (await call({ action: 'status' })).vendors || {}

// 업체 하나 — 5품번씩 차례로. onPart(key, { offers } | { error })
export async function lookupVendor(vendor, parts, onPart, isOff = () => false) {
  for (let i = 0; i < parts.length; i += 5) {
    if (isOff()) return
    const part = parts.slice(i, i + 5)
    let d
    try { d = await call({ action: 'lookup', vendor: vendor.id, parts: part.map(({ key, mpn }) => ({ key, mpn })) }) }
    catch (e) { if (!isOff()) parts.slice(i).forEach((p) => onPart(p.key, { error: e.message || '조회 실패' })); return }
    if (isOff()) return
    const by = new Map((d.results || []).map((r) => [r.key, r]))
    part.forEach((p) => onPart(p.key, by.get(p.key) || { error: '응답 없음' }))
    if (d.stop) { parts.slice(i + 5).forEach((p) => onPart(p.key, { error: d.stop })); return }
    if (i + 5 < parts.length) await new Promise((r) => setTimeout(r, vendor.gap))
  }
}

const up = (v) => String(v || '').toUpperCase()
const FILLER = new Set(['CONNECTIVITY', 'ELECTRONICS', 'ELECTRIC', 'INC', 'CORP', 'CO', 'LTD', 'THE', 'CORPORATION', 'COMPANY', 'INTERNATIONAL', 'GMBH', 'USA', 'AMERICA', 'PRODUCTS', 'CONTACT',
  'SEMICONDUCTOR', 'SEMICONDUCTORS', 'SEMI', 'TECHNOLOGY', 'TECHNOLOGIES', 'DEVICES', 'POWER', 'SYSTEMS', 'COMPONENTS', 'INDUSTRIES', 'INDUSTRIAL', 'GROUP', 'GLOBAL', 'AUTOMATION', 'SOLUTIONS', 'INSTRUMENTS', 'GENERAL', 'CONNECTORS', 'CABLE', 'WIRE', 'AND', 'OF', 'AG', 'KG', 'LLC', 'AMERICAN', 'NATIONAL'])
// 같은 회사의 다른 표기 — 확실한 것만
const alias = (v) => up(v).replace(/\bT\s*&\s*B\b/g, 'THOMAS BETTS').replace(/\bABB INSTALLATION PRODUCTS\b/g, 'ABB THOMAS BETTS')
const toks = (v) => alias(v).split(/[^A-Z0-9]+/).filter((x) => x.length >= 2 && !FILLER.has(x))
// 제조사가 같아 보이나 — 우리 쪽이 비었으면 모름(null). 이름 토막이 하나라도 같으면 같음
export function sameMfr(ours, theirs) {
  const a = toks(ours), b = toks(theirs)
  if (!a.length || !b.length) return null
  const A = a.join(''), B = b.join('')
  return a.some((x) => b.includes(x)) || A === B || (Math.min(A.length, B.length) >= 5 && (A.startsWith(B) || B.startsWith(A)))
}

// 납기 — 단위 없이 숫자만 오면(OnlineComponents) 주인지 일인지 단정하지 않는다
export const leadTxt = (v) => (/^\d+$/.test(String(v || '')) ? `${v} (단위 미표시)` : v || '')

// 원화 값 — 달러만 환율로 바꾼다. 다른 통화는 null (비교하지 않음)
//   add(%) = 더하는 몫 { usd, krw } — 달러는 관세 · 운임, 원화는 관세
export const toKrw = (p, cur, rate, add) => {
  const krw = /^KRW\??$/.test(cur)
  const k = p == null ? null : krw ? p : cur === 'USD' && rate > 0 ? p * rate : null
  return k == null ? null : k * (1 + (Number(krw ? add?.krw : add?.usd) || 0) / 100)
}

// 그 수량을 살 때 — 최소 주문 · 배수로 올린 수량과 그 구간 단가
export function priceAt(o, qty) {
  const want = Math.max(1, Math.ceil(Number(qty) || 1))
  const first = o.breaks?.[0]?.q || 1
  let buy = Math.max(want, o.moq || 1, first)
  const m = o.mult > 1 ? o.mult : 1
  buy = Math.ceil(buy / m) * m
  const b = [...(o.breaks || [])].reverse().find((x) => x.q <= buy)
  return b ? { buy, p: b.p } : null
}

// 업체 제안들 가운데 보여 줄 하나 — 같은 제조사 · 글자 그대로인 품번 먼저, 재고 되는 것 먼저, 그 수량 총액이 싼 것
//   ok = 가장 싼 곳 비교에 넣어도 되는 것 (제조사가 다르거나 · 하이픈이 다르거나 · 단가 기준이 불분명한 것은 뺀다)
export function bestOffer(offers, { qty, mfr, mpn, rate, add }) {
  const flat = (v) => up(v).replace(/\s/g, '')
  const want = Math.max(1, Math.ceil(Number(qty) || 1))
  const list = (offers || []).map((o) => {
    const at = priceAt(o, want)
    return { ...o, at, krw: at ? toKrw(at.p, o.cur, rate, add) : null, mfrOk: sameMfr(mfr, o.mfr), enough: o.stock != null && at != null && o.stock >= at.buy, over: !!at && at.buy > want, alike: !!mpn && flat(o.mpn) !== flat(mpn) }
  }).map((o) => ({ ...o, ok: o.krw != null && o.enough && o.mfrOk !== false && !o.alike && !o.unsure,
    warn: [o.mfrOk === false && `제조사 다름: ${o.mfr}`, o.alike && `품번 표기 다름: ${o.mpn}`, o.unsure].filter(Boolean).join(' · ') }))
  const key = (x) => [x.warn ? 1 : 0, x.at ? 0 : 1, x.enough ? 0 : 1, x.at ? x.at.p * x.at.buy : 0]
  list.sort((a, b) => { const p = key(a), q = key(b); for (let i = 0; i < p.length; i++) if (p[i] !== q[i]) return p[i] - q[i]; return 0 })
  return { best: list[0] || null, list }
}
