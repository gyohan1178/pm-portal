// Edwards 생산관리 — 메인 ASSY 대응표 (v4.294.0 · 황주현 12/3 요청서 1번)
//
//   호기 한 줄을 「메인 ASSY 이름」으로 보여 준다 (예: NKB943073 → NKB943,973 · IE0443201 → H2D-HPD).
//   대응표는 코드에 박지 않고 pm_settings 「ed_main_assy」 에 둔다 — 구매자재가 ⚙ 메인 ASSY 창에서 고친다.
//   어느 호기에 어느 메인 ASSY 가 걸렸나 = 수주대장 줄 중 대응표 품번인 줄의 메모 「PROJECT 이름 #호기」
//     (발주서 PDF · 엑셀 이관 줄 모두 이 모양 — lib/poPdf.js). 취소 줄은 뺀다. 납품 끝난 줄도 이름은 그대로 쓴다.
//   이 파일은 읽기만 한다 (저장은 saveMainAssy — pm_settings 한 줄).
//   v4.297.0 (12/4 회신) — 「파트」 칸: 생산관리 줄의 파트 = 그 PO 에 든 메인 ASSY 의 파트(기본 = 이름).
//     메인 ASSY 가 없는 발주(단품 ASSY · 하네스 단독 PO)는 생산관리에 줄을 만들지 않는다 (Edwards메인ASSY기준_반영_261204.sql)
import { fetchAll } from './paginate'
import { projOf } from './edMonthly'
import { normProj } from './edForecast'
import { hogiNums } from './edOrderSync'

export const MAIN_ASSY_KEY = 'ed_main_assy'
// 요청서(2026-12-03)에 적힌 대응표 — 저장된 값이 없을 때 ⚙ 창의 「처음 값」으로만 쓴다 (저장해야 표에 나옴)
export const MAIN_ASSY_SEED = [
  { code: 'NKB943073', name: 'NKB943,973' }, { code: 'NKB953073', name: 'NKB953' },
  { code: 'IE0443201', name: 'H2D-HPD' }, { code: 'IE0243171', name: 'H2D-LH' },
  { code: 'NKB902173', name: 'BDM' }, { code: 'IE0941100', name: 'BLENDER BOX' },
  { code: 'NKB929035', name: 'MFM' }, { code: 'IE0143558', name: 'HVM' }, { code: 'ISC143001', name: 'SIC' },
]

const s = (v) => (v == null ? '' : String(v).trim())
// 품번 비교용 — 대소문자 · 앞의 「ED-」 무시
export const mainCode = (c) => s(c).toUpperCase().replace(/^ED-/, '')

// 저장값 정리 — 빈 줄 · 같은 품번 두 번은 뺀다 (앞의 것이 순서)
export function cleanMainList(list) {
  const seen = new Set(), out = []
  for (const x of Array.isArray(list) ? list : []) {
    const code = mainCode(x?.code), name = s(x?.name)
    if (!code || !name || seen.has(code)) continue
    // 파트 (v4.297.0 · 12/4 회신) — 생산관리 줄의 파트 = 메인 ASSY. 비우면 이름과 같게 (DB 함수 pm_ed_order_lines 도 같은 규칙)
    const part = s(x?.part)
    seen.add(code); out.push(part && part !== name ? { code, name, part } : { code, name })   // 파트는 이름과 다를 때만 저장 (이름을 바꾸면 파트도 따라감)
  }
  return out
}

export async function loadMainAssy(supabase) {
  const { data, error } = await supabase.from('pm_settings').select('value').eq('key', MAIN_ASSY_KEY).maybeSingle()
  if (error) throw error
  return { saved: !!data, list: cleanMainList(data?.value?.list) }
}
export async function saveMainAssy(supabase, list, by) {
  const value = { list: cleanMainList(list), by: by || null, at: new Date().toISOString() }
  const { error } = await supabase.from('pm_settings').upsert({ key: MAIN_ASSY_KEY, value, updated_at: value.at })
  if (error) throw error
  return value
}

// 프로젝트 글 「Gen2 Plus_SS H2D #10 (NKB943,973)」 → { proj, nums:[10] }
//   이름은 첫 「#」 앞까지만 쓴다 — 「#3,4」 · 「(NKB943,973)」 의 숫자가 이름에 섞이지 않게
export function parseProjectText(text) {
  const t = s(text)
  if (!t) return null
  const cut = t.indexOf('#')
  const proj = projOf((cut >= 0 ? t.slice(0, cut) : t).replace(/\([^)]*\)/g, ' '))
  const h = /#\s*([\d\s,~#]+)/.exec(t)
  return proj ? { proj, nums: h ? hogiNums(h[1]) : [] } : null
}
// 줄 메모 「… · PROJECT Gen2 Plus_SS H2D #10 (NKB973)」 (lib/poPdf.js 가 끝에 붙임)
export function parseProject(note) {
  const m = /PROJECT\s+([^\n]+)/i.exec(s(note))
  return m ? parseProjectText(m[1].split(' · ')[0]) : null
}
// PO 머리 메모 「Gen2 Plus_SS H2D #10 (NKB973) / Harness 정한납품 4/14」 (lib/orderIntake.js — PROJECT 글자 없음)
//   호기 번호(#)가 있을 때만 프로젝트로 본다 (다른 메모를 프로젝트로 잘못 읽지 않게)
export function parseHeadMemo(memo) {
  const first = s(memo).split(' / ')[0]
  if (/^PROJECT\s/i.test(first)) return parseProject(first)
  return /#\s*\d/.test(first) ? parseProjectText(first) : null
}

// 대응표 품번인 수주대장 줄 → [{ code, proj, nums, po, line, done }]
export async function fetchMainAssyLines(supabase, list) {
  const codes = cleanMainList(list).map((x) => x.code)
  if (!codes.length) return []
  const want = [...new Set(codes.flatMap((c) => [c, `ED-${c}`]))]
  const items = new Map()
  for (let i = 0; i < want.length; i += 100) {
    const { data, error } = await supabase.from('items').select('id,std_code').in('std_code', want.slice(i, i + 100))
    if (error) throw error
    ;(data || []).forEach((x) => items.set(x.id, mainCode(x.std_code)))
  }
  const ids = [...items.keys()]
  if (!ids.length) return []
  const lines = []
  for (let i = 0; i < ids.length; i += 100) {
    lines.push(...await fetchAll(() => supabase.from('pm_order_line')
      .select('id,order_id,line_no,item_id,note,qty,delivered_qty,cancelled').in('item_id', ids.slice(i, i + 100)).order('id')))
  }
  const oids = [...new Set(lines.map((l) => l.order_id).filter(Boolean))]
  const heads = new Map()
  for (let i = 0; i < oids.length; i += 150) {
    const { data, error } = await supabase.from('pm_order').select('id,po_no,customer_code,memo,cancelled').in('id', oids.slice(i, i + 150))
    if (error) throw error
    ;(data || []).forEach((h) => heads.set(h.id, h))
  }
  const out = []
  for (const l of lines) {
    const h = heads.get(l.order_id)
    if (!h || l.cancelled || h.cancelled || !['ED', 'ETC'].includes(s(h.customer_code).toUpperCase())) continue   // v4.308.4 고객사 무관 (남일 · SNG …)
    const p = parseProject(l.note) || parseHeadMemo(h.memo)
    if (!p) continue
    out.push({ code: items.get(l.item_id), proj: p.proj, nums: p.nums, po: s(h.po_no), line: s(l.line_no),
      done: (Number(l.qty) || 0) > 0 && (Number(l.delivered_qty) || 0) >= (Number(l.qty) || 0) })
  }
  return out
}

// 호기 → 메인 ASSY 찾기표. lookup(pn, hogi) → [{ code, name, pos }] (대응표 순서)
//   프로젝트 이름은 생산관리와 같은 방식(normProj)으로 비교 · 같지 않으면 앞부분이 같은 것(「추정」)
export function mainAssyIndex(list, lines) {
  const order = new Map(cleanMainList(list).map((x, i) => [x.code, { ...x, i }]))
  const by = new Map()                 // normProj|호기번호 → Map(code → {pos})
  const projs = new Map()              // 호기번호 → Set(normProj)
  for (const l of lines || []) {
    if (!order.has(l.code)) continue
    const np = normProj(l.proj)
    for (const n of l.nums.length ? l.nums : ['-']) {
      const k = `${np}|${n}`
      if (!by.has(k)) by.set(k, new Map())
      const m = by.get(k)
      if (!m.has(l.code)) m.set(l.code, new Set())
      m.get(l.code).add(l.po)
      if (!projs.has(n)) projs.set(n, new Set())
      projs.get(n).add(np)
    }
  }
  return function lookup(pn, hogi) {
    const np = normProj(pn)
    if (!np) return []
    const nums = hogiNums(hogi)
    const got = new Map(); let guess = false
    for (const n of nums.length ? nums : ['-']) {
      let m = by.get(`${np}|${n}`)
      if (!m) {
        const near = [...(projs.get(n) || [])].filter((p) => p.startsWith(np) || np.startsWith(p))
        if (near.length === 1) { m = by.get(`${near[0]}|${n}`); guess = !!m }
      }
      for (const [code, pos] of m || []) {
        if (!got.has(code)) got.set(code, new Set())
        pos.forEach((p) => got.get(code).add(p))
      }
    }
    return [...got.entries()].map(([code, pos]) => ({ ...order.get(code), pos: [...pos], guess }))
      .sort((a, b) => a.i - b.i)
  }
}

// 대응표 줄마다 지금 쓰는 호기 수 (⚙ 창 「지금 쓰는 호기」)
export function mainAssyUse(lines) {
  const m = new Map()
  for (const l of lines || []) {
    if (!m.has(l.code)) m.set(l.code, new Set())
    for (const n of l.nums.length ? l.nums : ['-']) m.get(l.code).add(`${normProj(l.proj)}|${n}`)
  }
  return Object.fromEntries([...m].map(([k, v]) => [k, v.size]))
}

// ── 수주 「프로젝트 #호기」 (v4.308.4 · 황주현 12/8 요청 2) ─────────────────
//   호기는 따로 칸을 두지 않고 지금처럼 수주대장 PO 메모(memo) 앞부분 「AZ #5」 · 「Gen2 Plus_SS H2D #10 (NKB973)」 에 둔다.
//   생산관리(pm_ed_order_lines)가 이 글에서 프로젝트 · 호기를 읽어 줄을 만든다.
//   필수 = 고객사 Edwards · 기타(남일 · SNG …) 중 메인 ASSY 품번이 든 PO. SIC 는 원래 호기 없이 쓰므로 뺌. AX · VM · CSK 는 그대로
export const HOGI_CUSTS = ['ED', 'ETC']
export const hogiHead = (memo) => s(memo).split(' / ')[0]
export const hasHogi = (text) => /#\s*\d/.test(hogiHead(text))
// 이 PO 줄들 중 메인 ASSY → [{ code, name, part }] (SIC 뺌) — 비면 호기 필수 아님
export function hogiMains(cust, codes, list) {
  if (!HOGI_CUSTS.includes(s(cust).toUpperCase())) return []
  const m = new Map(cleanMainList(list).map((x) => [x.code, x]))
  const out = new Map()
  for (const c of codes || []) {
    const x = m.get(mainCode(c))
    if (x && s(x.part || x.name).toUpperCase() !== 'SIC') out.set(x.code, x)
  }
  return [...out.values()]
}
// 메모 앞부분만 바꾸기 — 「/ 뒤」(발주서 비고)는 그대로
export function withHogi(memo, head) {
  const rest = s(memo).split(' / ').slice(1).join(' / ')
  return [s(head), rest].filter(Boolean).join(' / ') || null
}
export const HOGI_HELP = '예: AZ #5 · SS H2D #20 · Hynix #33,34 — 「#」 뒤 숫자가 호기 (생산관리 줄이 이걸로 생김)'
