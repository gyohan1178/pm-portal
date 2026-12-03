// 시세 보기 — 온라인 쇼핑몰 단가 · 재고 · 납기 조회 (v4.265.0)
//   조회만 한다. 주문 · 저장 없음 (업체 약관: 결과를 보관하거나 자기 DB 를 만들면 안 됨 → 어디에도 쓰지 않고 그대로 돌려준다)
//   action
//     status : 업체마다 키가 들어 있는지 (있음 · 없음만, 값은 돌려주지 않음)
//     lookup : { vendor, parts: [{ key, mpn }] } — 한 번에 6품번까지
//   쓸 수 있는 사람: 승인된 계정 중 관리자 · 구매자재(편집)
//   시크릿 (Supabase → Edge Functions → Secrets) — 넣은 업체만 조회된다
//     DIGIKEY_CLIENT_ID · DIGIKEY_CLIENT_SECRET (· DIGIKEY_ACCOUNT_ID 있으면)
//     MOUSER_API_KEY / ELEMENT14_API_KEY / OLC_API_NAME · OLC_API_KEY / ARROW_LOGIN · ARROW_API_KEY
//     MCMASTER_USER · MCMASTER_PASSWORD · MCMASTER_CERT · MCMASTER_KEY (인증서 · 개인키 PEM 글 — 받은 .pfx 를 바꿔서)
//   ⚠ 마우저 · 엘리먼트 · OnlineComponents · Arrow 는 키가 주소에 들어간다 → 오류에 주소를 싣지 않는다
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.4'

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })
const env = (k: string) => (Deno.env.get(k) || '').trim()
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

type Offer = { mfr: string, mpn: string, sku: string, stock: number | null, lead: string, moq: number | null, mult: number | null, pack: string, cur: string, breaks: { q: number, p: number }[], url: string, note: string, unsure?: string }

const txt = (v: unknown) => String(v ?? '').trim()
const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null
  const m = String(v).replace(/,/g, '').match(/-?(?:\d+(?:\.\d+)?|\.\d+)/)
  return m ? Number(m[0]) : null
}
// 품번은 띄어쓰기 · 하이픈만 다른 것까지 같은 것으로 본다 (점 · 빗금이 다르면 다른 품번)
const same = (a: unknown, b: unknown) => txt(a).toUpperCase().replace(/[\s-]/g, '') === txt(b).toUpperCase().replace(/[\s-]/g, '')
const httpUrl = (v: unknown) => (/^https:\/\//i.test(txt(v)) ? txt(v) : '')
// 구간은 수량순 · 값 없는 것은 뺀다
const brk = (a: { q: number | null, p: number | null }[]) => a.filter((x) => x.q !== null && x.p !== null && x.p > 0).map((x) => ({ q: Number(x.q), p: Number(x.p) })).sort((x, y) => x.q - y.q)

class Stop extends Error {}   // 키 · 한도 문제 — 남은 품번도 더 부르지 않는다
async function call(url: string, init: RequestInit & { client?: unknown } = {}) {
  let r: Response
  try { r = await fetch(url, { ...init, signal: AbortSignal.timeout(15000) }) } catch { throw new Error('연결 실패 (응답 없음)') }
  const t = await r.text().catch(() => '')
  let j: any = null
  try { j = JSON.parse(t) } catch { /* 글로 온 오류 */ }
  return { status: r.status, j, over: /over (qps|rate|quota)|too ?many/i.test(t.slice(0, 500)) }
}
function gate(status: number, over = false) {
  if (over) throw new Stop('조회 한도 초과 — 잠시 뒤 다시 하세요')
  if (status === 401 || status === 403) throw new Stop('키가 거절됨 — 키 · 승인 상태를 확인하세요')
  if (status === 429) throw new Stop('조회 한도 초과 — 잠시 뒤 다시 하세요')
  if (status >= 500) throw new Error(`업체 서버 오류 ${status}`)
}

// ── 디지키 ── 토큰 10분
let dk: { t: string, until: number } | null = null
async function digikey(mpn: string, again = false): Promise<Offer[]> {
  const id = env('DIGIKEY_CLIENT_ID')
  if (!dk || dk.until < Date.now()) {
    const r = await call('https://api.digikey.com/v1/oauth2/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: id, client_secret: env('DIGIKEY_CLIENT_SECRET'), grant_type: 'client_credentials' }) })
    if (!r.j?.access_token) { if (r.status === 429) gate(429); throw new Stop(`로그인 실패 (${r.status}) — 키를 확인하세요`) }
    dk = { t: r.j.access_token, until: Date.now() + (Number(r.j.expires_in || 599) - 60) * 1000 }
  }
  const acc = env('DIGIKEY_ACCOUNT_ID')
  const r = await call('https://api.digikey.com/products/v4/search/keyword', {
    method: 'POST',
    headers: { Authorization: `Bearer ${dk.t}`, 'X-DIGIKEY-Client-Id': id, 'X-DIGIKEY-Locale-Site': 'KR', 'X-DIGIKEY-Locale-Currency': 'KRW', 'X-DIGIKEY-Locale-Language': 'en', ...(acc ? { 'X-DIGIKEY-Account-Id': acc } : {}), 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ Keywords: mpn.slice(0, 250), Limit: 20, Offset: 0, FilterOptionsRequest: { MarketPlaceFilter: 'ExcludeMarketPlace' } }),
  })
  if (r.status === 401) { dk = null; if (!again) return digikey(mpn, true) }
  gate(r.status)
  if (r.status === 404) return []
  if (r.status !== 200 || !r.j) throw new Error(`조회 실패 (${r.status})`)
  const cur = txt(r.j.SearchLocaleUsed?.Currency)
  const seen = new Set<string>(), out: Offer[] = []
  for (const p of [...(r.j.ExactMatches || []), ...(r.j.Products || [])]) {
    if (!same(p.ManufacturerProductNumber, mpn)) continue
    for (const v of p.ProductVariations || []) {
      const sku = txt(v.DigiKeyProductNumber)
      if (seen.has(sku) || v.MarketPlace) continue
      seen.add(sku)
      out.push({ mfr: txt(p.Manufacturer?.Name), mpn: txt(p.ManufacturerProductNumber), sku, stock: num(v.QuantityAvailableforPackageType ?? p.QuantityAvailable), lead: num(p.ManufacturerLeadWeeks) ? `${num(p.ManufacturerLeadWeeks)}주` : '',
        moq: num(v.MinimumOrderQuantity), mult: (num(v.StandardPackage) || 0) > 1 && num(v.MinimumOrderQuantity) === num(v.StandardPackage) ? num(v.StandardPackage) : null,   // 릴 통째는 릴 단위로만
        pack: txt(v.PackageType?.Name), cur, breaks: brk((v.StandardPricing || []).map((b: any) => ({ q: num(b.BreakQuantity), p: num(b.UnitPrice) }))), url: httpUrl(p.ProductUrl),
        note: [p.Discontinued ? '단종' : '', p.EndOfLife ? '단종 예정' : '', /not for new|last time|obsolete/i.test(txt(p.ProductStatus?.Status)) ? `신규 비권장 (${txt(p.ProductStatus?.Status)})` : '', v.TariffActive ? '관세 대상' : '', num(v.DigiReelFee) ? `릴 비용 ${num(v.DigiReelFee)}` : ''].filter(Boolean).join(' · ') })
    }
  }
  return out
}

// ── 마우저 ── 3~40자
async function mouser(mpn: string): Promise<Offer[]> {
  if (mpn.length < 3 || mpn.length > 40 || mpn.includes('|')) return []
  const r = await call(`https://api.mouser.com/api/v1/search/partnumber?apiKey=${encodeURIComponent(env('MOUSER_API_KEY'))}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ SearchByPartRequest: { mouserPartNumber: mpn, partSearchOptions: 'None' } }),
  })
  // 한도 · 키 오류가 200 · 403 으로 섞여 온다 — Errors 를 먼저 본다
  const er = (r.j?.Errors || [])[0]
  if (er) {
    const c = `${er.Code || ''} ${er.Message || ''} ${er.PropertyName || ''}`
    if (/TooMany|MaxCall|limit|exceed/i.test(c)) throw new Stop('조회 한도 초과 — 잠시 뒤 다시 하세요')
    if (/api ?key|unauthor|forbidden/i.test(c)) throw new Stop('키가 거절됨 — 키 · 승인 상태를 확인하세요')
    throw new Error(`조회 실패 (${txt(er.Code) || r.status})`)
  }
  gate(r.status)
  if (r.status !== 200 || !r.j) throw new Error(`조회 실패 (${r.status})`)
  return (r.j.SearchResults?.Parts || []).filter((p: any) => same(p.ManufacturerPartNumber, mpn)).map((p: any) => {
    const days = /day/i.test(txt(p.LeadTime)) ? num(p.LeadTime) : null
    return { mfr: txt(p.Manufacturer), mpn: txt(p.ManufacturerPartNumber), sku: txt(p.MouserPartNumber), stock: num(p.AvailabilityInStock) ?? (/in stock/i.test(txt(p.Availability)) ? num(p.Availability) : 0),
      lead: days ? `${Math.ceil(days / 7)}주` : txt(p.LeadTime), moq: num(p.Min), mult: num(p.Mult), pack: '', cur: txt(p.PriceBreaks?.[0]?.Currency),
      // RawPrice 가 없으면 글로 온 값 — 쉼표가 소수점인 표기(0,58)는 읽지 않는다 (잘못 읽느니 비움)
      breaks: brk((p.PriceBreaks || []).map((b: any) => { const s = txt(b.Price).replace(/[^\d.,]/g, ''); return { q: num(b.Quantity), p: Number(b.RawPrice) > 0 ? Number(b.RawPrice) : /^\d{1,3}(,\d{3})*(\.\d+)?$|^\d+(\.\d+)?$/.test(s) ? num(s) : null } })),
      url: httpUrl(p.ProductDetailUrl), note: [txt(p.IsDiscontinued) === 'true' ? '단종' : '', txt(p.LifecycleStatus), txt(p.RestrictionMessage)].filter(Boolean).join(' · ') }
  })
}

// ── 엘리먼트14 (한국 매장) — 통화 칸이 없다 → 화면에 「원화로 봄」이라고 적는다
async function element14(mpn: string): Promise<Offer[]> {
  const q = new URLSearchParams({ term: `manuPartNum:${mpn}`, 'storeInfo.id': 'kr.element14.com', 'resultsSettings.offset': '0', 'resultsSettings.numberOfResults': '20', 'resultsSettings.responseGroup': 'medium', 'callInfo.responseDataFormat': 'JSON', 'callInfo.apiKey': env('ELEMENT14_API_KEY') })
  const r = await call(`https://api.element14.com/catalog/products?${q}`)
  gate(r.status, r.status !== 200 && r.over)
  if (!r.j) throw new Error(`조회 실패 (${r.status})`)
  const root = r.j.manufacturerPartNumberSearchReturn || r.j.keywordSearchReturn || r.j[Object.keys(r.j).find((k) => /Return$/.test(k)) || '']
  if (!root) {
    if (r.status === 400 || r.status === 404) return []   // 없는 품번(200004)
    throw new Error(`조회 실패 (${r.status})`)
  }
  return (root.products || []).filter((p: any) => same(p.translatedManufacturerPartNumber, mpn)).map((p: any) => ({
    mfr: txt(p.brandName || p.vendorName), mpn: txt(p.translatedManufacturerPartNumber), sku: txt(p.sku), stock: num(p.stock?.level), lead: num(p.stock?.leastLeadTime) ? `${num(p.stock.leastLeadTime)}일` : '',
    moq: num(p.translatedMinimumOrderQuality), mult: null, pack: [num(p.packSize) && Number(num(p.packSize)) > 1 ? `${num(p.packSize)}개 묶음` : '', txt(p.unitOfMeasure)].filter(Boolean).join(' '), cur: 'KRW?',
    breaks: brk((p.prices || []).map((b: any) => ({ q: num(b.from), p: num(b.cost) }))),
    url: txt(p.sku) ? `https://kr.element14.com/search?st=${encodeURIComponent(txt(p.sku))}` : '', note: '', unsure: (num(p.packSize) || 1) > 1 ? `${num(p.packSize)}개 묶음 — 단가가 묶음 값일 수 있음` : '',
  }))
}

// ── OnlineComponents — 값이 모두 글자로 온다. 품번에 「/」가 있을 수 있어 여러 품번 조회(POST)를 쓴다
async function olc(mpn: string): Promise<Offer[]> {
  const r = await call(`https://api.onlinecomponents.com/wapi/v1/${encodeURIComponent(env('OLC_API_NAME'))}/multisearch/1/20/${encodeURIComponent(env('OLC_API_KEY'))}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ multiPartSearchItems: [{ partNumber: mpn }] }),
  })
  gate(r.status)
  if (r.status === 404) throw new Stop('주소를 찾지 못함 — API 이름 · 키를 확인하세요')
  if (r.status !== 200 || !Array.isArray(r.j)) throw new Error(`조회 실패 (${r.status})`)
  return r.j.filter((p: any) => same(p.partNumber, mpn)).map((p: any) => ({
    mfr: txt(p.manufacturer), mpn: txt(p.partNumber), sku: txt(p.productid), stock: num(p.quantityAvailable), lead: txt(p.factoryLeadTimeTxt) || txt(p.factoryLeadTime),
    moq: num(p.moq), mult: num(p.multiple), pack: txt(p.packageType), cur: txt(p.currency), breaks: brk((p.price_breaks || []).map((b: any) => ({ q: num(b.pricebreak), p: num(b.pricelist) }))),
    url: httpUrl(p.productUrl), note: num(p.onOrderQuantity) ? `입고 예정 ${num(p.onOrderQuantity)}` : '', unsure: txt(p.pricingBasis) && !/^(each|ea|1|per ?each|unit)$/i.test(txt(p.pricingBasis)) ? `단가 기준 ${txt(p.pricingBasis)}` : '',
  }))
}

// ── Arrow (Arrow.com · Verical) — 잘못된 요청도 200 으로 온다 → transactionArea 의 success 를 본다
async function arrow(mpn: string): Promise<Offer[]> {
  const q = new URLSearchParams({ login: env('ARROW_LOGIN'), apikey: env('ARROW_API_KEY'), search_token: mpn, rows: '25' })
  const r = await call(`https://api.arrow.com/itemservice/v4/en/search/token?${q}`)
  gate(r.status, r.over && !r.j)
  const root = r.j?.itemserviceresult
  if (r.status !== 200 || !root) throw new Error(`조회 실패 (${r.status})`)
  const res = root.transactionArea?.[0]?.response
  if (res && String(res.success) !== 'true') {
    const m = txt(res.returnMsg)
    if (/login|api ?key|authori[sz]|credential|permission|denied/i.test(m)) throw new Stop('키가 거절됨 — 키 · 승인 상태를 확인하세요')
    if (/no (result|match|part|record|data)|not found/i.test(m)) return []
    if (/(rate|daily|request|call|usage) ?limit|too many|quota/i.test(m)) throw new Stop('조회 한도 초과 — 잠시 뒤 다시 하세요')
    throw new Error(`조회 실패 (${txt(res.returnCode) || r.status})`)
  }
  const out: Offer[] = [], seen = new Set<string>()
  for (const p of root.data?.[0]?.PartList || []) {
    if (!same(p.partNum, mpn)) continue
    const srcs = [...(p.InvOrg?.sources || []), ...(p.InvOrg?.webSites || []).flatMap((w: any) => w?.sources || [])]
    for (const s of srcs) for (const x of s?.sourceParts || []) {
      // 같은 재고가 여러 사이트에 겹쳐 온다 — 값까지 똑같을 때만 하나로
      const id = JSON.stringify([p.itemId, s.sourceCd, s.currency, x.sourcePartId, x.containerType, x.dateCode, x.packSize, x.minimumOrderQuantity, x.Availability, x.Prices])
      if (seen.has(id)) continue
      seen.add(id)
      const pk = num(x.packSize) || 1, av = x.Availability || []
      out.push({ mfr: txt(p.manufacturer?.mfrName), mpn: txt(p.partNum), sku: txt(s.displayName) || txt(s.sourceCd), stock: av.length ? av.reduce((a: number, v: any) => a + (num(v?.fohQty) || 0), 0) : null,
        lead: num(x.arrowLeadTime) || num(x.mfrLeadTime) ? `${num(x.arrowLeadTime) || num(x.mfrLeadTime)}주` : '', moq: num(x.minimumOrderQuantity), mult: pk > 1 ? pk : null, pack: txt(x.containerType), cur: txt(s.currency),
        breaks: brk((x.Prices?.resaleList || []).map((b: any) => ({ q: num(b?.minQty), p: num(b?.price) }))), url: httpUrl((x.resources || []).find((y: any) => y?.type === 'detail')?.uri),
        note: [txt(x.shipsFrom) && `출발 ${txt(x.shipsFrom)}`, txt(x.shipsIn), x.isNcnr ? '취소 · 반품 불가' : '', x.tariffFlag ? '관세 대상' : '', txt(x.dateCode) && `DC ${txt(x.dateCode)}`].filter(Boolean).join(' · ') })
    }
  }
  return out
}

// ── McMaster ── 승인받은 계정 + 클라이언트 인증서. 품번을 먼저 등록(구독)해야 단가를 준다 · 재고 · 납기 없음
//   등록은 조회할 때 처음 한 번 (업체 쪽 등록 수 · 하루 등록 한도 있음, 숫자는 비공개)
let mc: { c: unknown, t: string, until: number } | null = null
// PEM 다시 짜기 — Secrets 칸에 붙이면 줄바꿈이 빠지거나 띄어쓰기로 바뀌고, openssl 은 「Bag Attributes」 글을 앞에 붙인다
//   BEGIN … END 사이 글자만 모아 64자씩 다시 줄을 나눈다 (want: 받을 이름들 — 암호 걸린 키는 따로 막는다)
const pem = (k: string, want: string[]) => {
  const s = env(k).replace(/\\n/g, '\n')
  const out: string[] = []
  for (const m of s.matchAll(/-----BEGIN ([A-Z0-9 ]+)-----([\s\S]*?)-----END \1-----/g)) {
    if (m[1].startsWith('ENCRYPTED') || /Proc-Type:/i.test(m[2])) throw new Stop('인증서 키에 암호가 걸려 있음 — openssl 명령에 -nodes 를 붙여 다시 꺼내 넣으세요')
    if (!want.includes(m[1])) continue
    const b = m[2].replace(/[^A-Za-z0-9+/=]/g, '')
    out.push(`-----BEGIN ${m[1]}-----\n${b.match(/.{1,64}/g)?.join('\n') || ''}\n-----END ${m[1]}-----\n`)
  }
  return out.join('')
}
async function mcLogin() {
  if (mc && mc.until > Date.now()) return mc
  let c = mc?.c
  if (!c) {
    const make = (Deno as any).createHttpClient
    if (typeof make !== 'function') throw new Stop('이 서버에서는 인증서 접속이 안 됨')
    const cert = pem('MCMASTER_CERT', ['CERTIFICATE']), key = pem('MCMASTER_KEY', ['PRIVATE KEY', 'RSA PRIVATE KEY', 'EC PRIVATE KEY'])
    if (!cert) throw new Stop('인증서를 읽지 못함 — MCMASTER_CERT 에 -----BEGIN CERTIFICATE----- 부터 END 까지 넣었는지 확인하세요')
    if (!key) throw new Stop('인증서를 읽지 못함 — MCMASTER_KEY 에 -----BEGIN PRIVATE KEY----- 부터 END 까지 넣었는지 확인하세요')
    // Deno 2 는 cert · key, 그 전 판은 certChain · privateKey — 모르는 이름은 조용히 무시하므로 판을 보고 하나만 쓴다
    const major = Number(String((Deno as any).version?.deno || '2').split('.')[0]) || 2
    const o = major >= 2 ? { cert, key } : { certChain: cert, privateKey: key }
    try { c = make(o) } catch (e) { throw new Stop('인증서를 읽지 못함 — ' + String((e as Error)?.message || e).slice(0, 120)) }
  }
  let r: Awaited<ReturnType<typeof call>>
  try { r = await call('https://api.mcmaster.com/v1/login', { method: 'POST', client: c, headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ UserName: env('MCMASTER_USER'), Password: env('MCMASTER_PASSWORD') }) }) } catch { throw new Stop('McMaster 접속 실패 — 인증서를 확인하세요') }
  // 로그인 실패를 되풀이하면 잠길 수 있어 바로 멈춘다
  if (!r.j?.AuthToken) throw new Stop(`로그인 실패 (${r.status}) — 인증서 · 계정을 확인하세요`)
  mc = { c, t: r.j.AuthToken, until: Date.now() + 12 * 3600e3 }
  return mc
}
async function mcmaster(mpn: string, again = false): Promise<Offer[]> {
  const pn = mpn.toUpperCase()
  if (!/^[0-9A-Z-]{3,20}$/.test(pn)) return []
  const m = await mcLogin()
  const h = { Authorization: `Bearer ${m.t}`, Accept: 'application/json', 'Content-Type': 'application/json' }
  const price = () => call(`https://api.mcmaster.com/v1/products/${pn}/price`, { client: m.c, headers: h })
  const code = (r: { j: any }) => `${r.j?.ErrorCode || ''} ${r.j?.ErrorMessage || ''} ${r.j?.ErrorDescription || ''}`
  let p = await price(), info: any = null
  if (p.status === 403 && /NOT_SUBSCRIBED/i.test(code(p))) {
    const s = await call('https://api.mcmaster.com/v1/products', { method: 'PUT', client: m.c, headers: h, body: JSON.stringify({ URL: `https://mcmaster.com/${pn}` }) })
    if (s.status === 400 || s.status === 404) return []   // 없는 품번
    if (s.status !== 200 && s.status !== 201) throw new Stop(`조회 실패 (품번 등록 ${s.status})`)
    info = s.j
    p = await price()
  }
  if (p.status === 401 || (p.status === 403 && /EXPIRED|TOKEN/i.test(code(p)))) { if (mc) mc.until = 0; if (!again) return mcmaster(mpn, true) }
  if (p.status === 400 || p.status === 404) return []
  gate(p.status, p.over)
  if (p.status !== 200 || !Array.isArray(p.j)) throw new Error(`조회 실패 (${p.status})`)
  if (!info) { const g = await call(`https://api.mcmaster.com/v1/products/${pn}`, { client: m.c, headers: h }).catch(() => null); info = g && g.status === 200 ? g.j : null }   // 이름 · 단종 여부 (못 받아도 단가는 보여 준다)
  const uoms = [...new Set(p.j.map((x: any) => txt(x?.UnitOfMeasure)))]
  const each = uoms.length === 1 && /^(each|ea)$/i.test(String(uoms[0]))
  const pq = each ? 1 : mcPackQty(info, uoms)
  if (!each) console.log('mcm-shape', pn, JSON.stringify({ uoms, pq, keys: Object.keys(info || {}), specs: (info?.Specifications || []).map((s: any) => [txt(s?.Attribute), (Array.isArray(s?.Values) ? s.Values : [s?.Value]).map(txt).join('|')]) }).slice(0, 1800))   // 포장 수량 칸 확인용 (제품 정보만)
  const rows = p.j.map((x: any) => ({ q: num(x?.MinimumQuantity), p: num(x?.Amount) }))
  const base = { mfr: 'McMaster-Carr', mpn: pn, sku: pn, stock: null, lead: '', cur: 'USD', url: `https://www.mcmaster.com/${pn}`,
    note: [info && !/^active$/i.test(txt(info.ProductStatus)) ? txt(info.ProductStatus) : '', txt(info?.FamilyDescription), txt(info?.DetailDescription)].filter(Boolean).join(' · ') }
  // 팩으로 파는 품번 — 포장 수량을 알면 개당 단가로 바꾼다 (주문은 팩 단위라 최소 · 배수 = 팩 수량)
  if (pq && pq > 1) {
    const packTxt = rows.map((r: any) => `$${r.p}/팩`).slice(0, 1).join('')
    return [{ ...base, moq: pq, mult: pq, pack: `${pq}개 팩 (${packTxt})`,
      breaks: brk(rows.map((r: any) => ({ q: (r.q || 1) * pq, p: Math.round((r.p / pq) * 1e5) / 1e5 }))), unsure: '' }]
  }
  return [{ ...base, moq: null, mult: null, pack: uoms.join(' / '), breaks: brk(rows),
    unsure: each ? '' : `단가 단위 ${uoms.join(' / ') || '모름'} — 포장 수량을 못 찾음` }]
}
// 포장 수량 — 제품 정보의 사양(Packaging · Package Quantity …) 또는 글 속 「Packs of 100」
function mcPackQty(info: any, uoms: string[]): number | null {
  const n = (s: string) => { const v = Number(String(s).replace(/,/g, '')); return v > 0 && v < 1e6 ? v : null }
  for (const s of (Array.isArray(info?.Specifications) ? info.Specifications : [])) {
    const a = txt(s?.Attribute), v = (Array.isArray(s?.Values) ? s.Values : [s?.Value]).map(txt).join(' ')
    if (/pack|package|pkg/i.test(a)) { const m = v.match(/([\d,]+)/); if (m && n(m[1])) return n(m[1]) }
  }
  const all = `${uoms.join(' ')} ${JSON.stringify(info || {})}`
  const m = all.match(/\b(?:packs?|pkgs?\.?|packages?|box(?:es)?|bags?)\s+of\s+([\d,]+)/i)
  return m ? n(m[1]) : null
}

// gap = 품번 사이 쉬는 시간 (마우저 분당 30 · 디지키 120 · OnlineComponents 100)
const VENDORS: Record<string, { need: string[], gap: number, run: (mpn: string) => Promise<Offer[]> }> = {
  digikey: { need: ['DIGIKEY_CLIENT_ID', 'DIGIKEY_CLIENT_SECRET'], gap: 550, run: digikey },
  mouser: { need: ['MOUSER_API_KEY'], gap: 2100, run: mouser },
  element14: { need: ['ELEMENT14_API_KEY'], gap: 600, run: element14 },
  olc: { need: ['OLC_API_NAME', 'OLC_API_KEY'], gap: 650, run: olc },
  arrow: { need: ['ARROW_LOGIN', 'ARROW_API_KEY'], gap: 250, run: arrow },
  mcmaster: { need: ['MCMASTER_USER', 'MCMASTER_PASSWORD', 'MCMASTER_CERT', 'MCMASTER_KEY'], gap: 400, run: mcmaster },
}
const ready = (v: string) => VENDORS[v].need.every((k) => env(k))

// AI 연결(OAuth client_id) 토큰은 받지 않는다 — 조회 전용 커넥터 토큰으로 이 함수를 못 쓰게 (v4.278.0)
const aiTok = (t: string) => { try { const b = t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'); return !!JSON.parse(atob(b + '==='.slice((b.length + 3) % 4))).client_id } catch { return false } }
async function allowed(req: Request) {
  const tok = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '')
  if (!tok || aiTok(tok)) return false
  const { data, error } = await db.auth.getUser(tok)
  if (error || !data.user) return false
  const { data: p } = await db.from('pm_profiles').select('role,status,dept').eq('id', data.user.id).maybeSingle()
  return !!p && p.status === 'approved' && (p.role === 'admin' || (p.role === 'editor' && p.dept === '구매자재'))
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (!(await allowed(req))) return json({ error: '구매자재 · 관리자만 쓸 수 있습니다' }, 403)
  let body: any = {}
  try { body = await req.json() } catch { /* 빈 몸 */ }
  if (body?.action === 'status') return json({ vendors: Object.fromEntries(Object.keys(VENDORS).map((v) => [v, ready(v)])) })
  if (body?.action !== 'lookup') return json({ error: 'unknown action' }, 400)

  const name = txt(body.vendor)
  if (!Object.hasOwn(VENDORS, name)) return json({ error: '모르는 업체' }, 400)
  if (!ready(name)) return json({ error: '키가 아직 없습니다' }, 400)
  const V = VENDORS[name]
  const parts = (Array.isArray(body.parts) ? body.parts : []).slice(0, 6).map((p: any) => ({ key: txt(p?.key).slice(0, 80), mpn: txt(p?.mpn).slice(0, 80) })).filter((p: any) => p.key && p.mpn)
  const results: unknown[] = []
  let stop = ''
  const t0 = Date.now()   // 서버 함수는 150초쯤에 끊긴다 — 그 전에 받은 것까지 돌려준다
  for (const [i, p] of parts.entries()) {
    if (stop) { results.push({ key: p.key, error: stop }); continue }
    if (Date.now() - t0 > 60000) { results.push({ key: p.key, error: '시간 초과 — 다시 조회하세요' }); continue }
    if (i) await sleep(V.gap)
    try { results.push({ key: p.key, offers: await V.run(p.mpn) }) }
    catch (e) {
      if (e instanceof Stop) stop = e.message
      // 우리가 쓴 글만 내보낸다 — 그 밖의 오류 글에는 주소(키)가 섞일 수 있다
      results.push({ key: p.key, error: e instanceof Stop || /^(연결 실패|업체 서버 오류|조회 실패)/.test((e as Error).message) ? (e as Error).message : '응답을 읽지 못함' })
    }
  }
  return json({ vendor: name, at: new Date().toISOString(), stop, results })
})
