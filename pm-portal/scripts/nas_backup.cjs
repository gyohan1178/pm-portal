// 포털 데이터를 NAS 에 매일 백업한다 — 기준코드 · BOM · 수주대장 · 생산관리 · 하네스 진도
//
//   직원들이 포털에 안 들어가도 NAS 에서 엑셀로 열어 볼 수 있게, 그리고 포털에 문제가 생겨도 회사 안에 자료가 남게.
//   NAS 의 사본은 그날 시점 자료다. 고쳐도 포털에는 반영되지 않는다 — 최신 · 수정은 포털에서.
//
//   저장 위치: \\jinsuntech-nas\3. 지원본부\10. pm-backup\   (2026-12-01 공용폴더에서 옮김 — 단가가 들어 있어 지원본부만)
//     최신\기준코드.xlsx · BOM.xlsx · 수주대장.xlsx · 생산관리.xlsx · 하네스진도.xlsx    항상 같은 이름 — 근무시간 30분마다 덮어씀 (바로가기용)
//     YYYY-MM-DD\수주대장_YYYYMMDD.xlsx …                    하루 한 번 날짜별 보관 (덮어쓰지 않고 쌓임)
//       수주대장   PO · 품목 · 변경 이력
//       생산관리   시트별: AX 주요호기 · AX Sub Assy · AX 3rd party · AX 하네스 · Edwards · CSK · VM (+ 그룹 · 대상 품번)
//       기준코드   품목 전체 (품번 · 품명 · 매입가 · 구매처 · 제조사 · LT · MOQ · 고객사코드)
//       BOM        ASSY 목록 + 고객사별 BOM 줄 (지금 등록된 것 · 지난 버전은 안 넣음)
//       하네스진도 진행 중 하네스 PO 줄별 공정 진도 (HARN ASSY 탭과 같은 줄) · 검사까지 끝난 줄 = 「재고」
//
// 쓰는 법
//   node scripts/nas_backup.cjs           하루 백업: 날짜 폴더 + 최신 (scripts/nas_backup.bat — 매일 저녁 1번)
//   node scripts/nas_backup.cjs --latest  최신만 덮어씀 (scripts/nas_backup_latest.bat — 근무시간 30분마다)
//   node scripts/nas_backup.cjs --dry     읽기만 하고 파일은 안 만든다 (건수 확인)
//
//   최신 파일을 누가 열어 두고 있으면 덮어쓸 수 없다 → 그 파일만 건너뛰고 다음 회차에 다시 쓴다
//
// 필요한 것: 환경변수 SUPABASE_KEY (service_role 키 — nas_upload.js 와 같은 것)
//   anon 키를 쓰면 RLS 에 막혀 빈 표가 나온다 → 표가 0건이면 경고를 남긴다

const fs = require('fs')
const path = require('path')
const XLSX = require('xlsx')
const { createClient } = require('@supabase/supabase-js')

// 주소: 환경 변수 SUPABASE_URL (서울 이전 v4.310.1) — 없으면 예전 주소. 이전 당일 SUPABASE_URL · SUPABASE_KEY 를 함께 서울 것으로 바꾼다
const SUPABASE_URL = String(process.env.SUPABASE_URL || 'https://zlmdxxginskguqqitsbp.supabase.co').trim().replace(/\/+$/, '')
const SUPABASE_KEY = process.env.SUPABASE_KEY || ''
// 열쇠와 주소가 같은 프로젝트인지 (서울 이전 v4.310.1) — 옛 형식(JWT) 열쇠에는 프로젝트 ID(ref)가 들어 있다.
//   다르면 옛 DB 를 백업하거나 빈 표를 받게 되므로 바로 멈춘다. 새 형식 열쇠(sb_secret_…)는 ID 가 없어 넘어간다.
try {
  const ref = JSON.parse(Buffer.from(String(SUPABASE_KEY).split('.')[1] || '', 'base64url').toString() || '{}').ref
  const host = new URL(SUPABASE_URL).hostname.split('.')[0]
  if (ref && ref !== host) { console.error(new Date().toLocaleString('ko-KR'), '| 열쇠(SUPABASE_KEY)는', ref, '프로젝트 것인데 주소는', host, '— 환경 변수 SUPABASE_URL · SUPABASE_KEY 를 같은 프로젝트로 맞추세요'); process.exit(1) }
} catch { /* 열쇠 모양을 못 읽으면 그대로 진행 */ }
const NAS_DIR = process.env.PM_BACKUP_DIR || '\\\\jinsuntech-nas\\3. 지원본부\\10. pm-backup'
const DRY = process.argv.includes('--dry')
const LATEST_ONLY = process.argv.includes('--latest')

const log = (...a) => console.log(new Date().toLocaleString('ko-KR'), '|', ...a)
const kst = () => new Date(Date.now() + 9 * 3600000)
const ymd = (d) => d.toISOString().slice(0, 10)
const hm = (t) => { if (!t) return ''; const d = new Date(Date.parse(t) + 9 * 3600000).toISOString(); return `${d.slice(5, 10)} ${d.slice(11, 16)}` }
const P = (s) => String(s ?? '').trim().toUpperCase()
const N = (s) => String(s ?? '').trim().replace(/\.0$/, '')
const pnOf = (code) => String(code || '').replace(/^AX-/i, '')

// ─────────────────────────────────────────────
// 읽기 — 1000행 제한이 있어 나눠 읽는다
// ─────────────────────────────────────────────
async function readAll(build, label) {
  const out = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await build().range(from, from + 999)
    if (error) throw new Error(`${label} 읽기 실패: ${error.message}`)
    out.push(...(data || []))
    if (!data || data.length < 1000) break
  }
  return out
}
const readTable = (sb, name, order = ['id']) =>
  readAll(() => order.reduce((q, k) => q.order(k, { ascending: true }), sb.from(name).select('*')), name)

async function readIn(sb, table, sel, col, values, size = 150) {
  const out = [], list = [...new Set(values.filter(Boolean))]
  for (let i = 0; i < list.length; i += size) {
    out.push(...await readAll(() => sb.from(table).select(sel).in(col, list.slice(i, i + size)).order('id'), table))
  }
  return out
}

// ─────────────────────────────────────────────
// 엑셀 — 칸 하나는 32,767자까지라 긴 값(JSON 등)은 잘라 둔다
// ─────────────────────────────────────────────
const CELL_MAX = 32000
const cellOf = (v) => {
  if (v === null || v === undefined) return ''
  if (typeof v === 'object') v = JSON.stringify(v)
  if (typeof v === 'string' && v.length > CELL_MAX) return v.slice(0, CELL_MAX) + ' …(잘림)'
  return v
}
function addSheet(wb, name, rows, cols) {
  const keys = cols || [...new Set(rows.flatMap(r => Object.keys(r)))]
  if (!keys.length) { XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['(자료 없음)']]), name.slice(0, 31)); return }
  const aoa = [keys, ...rows.map(r => keys.map(k => cellOf(r[k])))]
  const ws = XLSX.utils.aoa_to_sheet(aoa)
  ws['!cols'] = keys.map((k, i) => ({ wch: Math.min(40, Math.max(String(k).length * 2, ...aoa.slice(1, 200).map(r => String(r[i] ?? '').length)) + 2) }))
  ws['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: aoa.length - 1, c: Math.max(0, keys.length - 1) } }) }
  XLSX.utils.book_append_sheet(wb, ws, name.slice(0, 31))
}
function warnEmpty(label, rows) { if (!rows.length) log(`  ⚠ ${label} 0건 — service_role 키인지 확인`) }

// ─────────────────────────────────────────────
// 0) 기준코드 전체 (2026-12-01) — 포털 화면은 300건 · 검색 3,000건까지라 전체는 여기서
//    매입가 · 구매처가 들어 있다 — 회사 전체가 보는 폴더에 두지 않는다
// ─────────────────────────────────────────────
// 구분 — 화면과 같은 규칙 (src/lib/utils.js getCategoryCode · catOf 그대로)
function getCategoryCode(stdCode) {
  if (!stdCode) return null
  // 실제 js_code 형식: 'JS-SM0294'(대시 없음) 및 'JS-SM-0294'(대시 있음) 모두 허용
  const m = String(stdCode).toUpperCase().match(/^JS-?([A-Z]{2})/)
  return m ? m[1] : null
}
const JS_CAT = { CA: '케이블', WI: '와이어', CN: '커넥터', BK: '차단기', EL: '전장', SM: '판금', AS: '어셈블리', HS: '하네스', HW: '하드웨어', ET: '기타' }
const catOf = (i) => JS_CAT[getCategoryCode(i.js_code)] || i.type || '-'

// 품목 — 기준코드 · BOM 이 같이 쓴다 (한 번만 읽음)
let ITEMS = null
const loadItems = (sb) => (ITEMS ||= readAll(() => sb.from('items').select('id,std_code,js_code,name,type,category,unit,spec,manufacturer,manufacturer_code,lt_weeks,moq,safety_stock,dept,stock_managed,vendor_id,purchase_price,price_fx,fx_currency,unit_weight,updated_at').order('id'), 'items').catch(e => { ITEMS = null; throw e }))

async function backupItems(sb) {
  const [items, vendors, codes] = await Promise.all([
    loadItems(sb),
    readAll(() => sb.from('vendors').select('id,name').order('id'), 'vendors'),
    readAll(() => sb.from('customer_item_codes').select('id,item_id,customer_code').order('id'), 'customer_item_codes'),
  ])
  const vn = new Map(vendors.map(v => [v.id, v.name])), cc = new Map()
  codes.forEach(c => { if (c.customer_code) cc.set(c.item_id, [...(cc.get(c.item_id) || []), c.customer_code]) })
  items.sort((a, b) => String(a.std_code || '').localeCompare(String(b.std_code || '')))
  log(`기준코드 ${items.length} · 매입가 있음 ${items.filter(i => Number(i.purchase_price) > 0).length}`)
  warnEmpty('기준코드', items)
  if (!items.length || !vendors.length || !codes.length) throw new Error(`품목 ${items.length} · 구매처 ${vendors.length} · 고객사코드 ${codes.length} — 0건이 있어 파일을 만들지 않음`)
  const rows = () => items.map(i => ({
    '기준코드': i.js_code || i.std_code || '', 'STD코드': i.std_code || '', '고객사코드': (cc.get(i.id) || []).join(', '), '품명': i.name || '',
    '매입가(원)': Number(i.purchase_price) > 0 ? Number(i.purchase_price) : '', '외화단가': i.price_fx ?? '', '통화': i.fx_currency || '', '구매처': vn.get(i.vendor_id) || '',
    '구분': catOf(i), '자재구분': i.type || '', '분류': i.category || '', '단위': i.unit || '', '규격': i.spec || '', '제조사': i.manufacturer || '', '제조사품번': i.manufacturer_code || '', 'LT(주)': i.lt_weeks ?? '', 'MOQ': i.moq ?? '', '안전재고': i.safety_stock ?? '',
    '관리부서': i.dept || '', '재고관리': i.stock_managed === false ? '제외' : '관리', '개당무게(g)': i.unit_weight ?? '', '수정일': i.updated_at ? ymd(new Date(Date.parse(i.updated_at) + 9 * 3600000)) : '',
  }))
  if (DRY) return
  const wb = XLSX.utils.book_new()
  addSheet(wb, '기준코드', rows())
  return wb
}

// ─────────────────────────────────────────────
// 0-2) BOM (2026-12-01) — 고객사별 시트. 줄 순서 = 포털 (ASSY → seq) · 단가는 안 넣는다 (기준코드 파일에)
// ─────────────────────────────────────────────
async function backupBom(sb) {
  const [items, projects, customers, bom] = await Promise.all([
    loadItems(sb),
    readAll(() => sb.from('projects').select('id,customer_id,code,name,rev,status').order('id'), 'projects'),
    readAll(() => sb.from('customers').select('id,code,name').order('id'), 'customers'),
    readAll(() => sb.from('bom').select('id,customer_id,project_id,item_id,qty_per_unit,memo,level,parent_item_id,seq,item_rev,item_edition,quote_excluded,exclude_memo').order('id'), 'bom'),
  ])
  const it = new Map(items.map(i => [i.id, i])), pj = new Map(projects.map(p => [p.id, p]))
  const noItem = bom.filter(b => !it.has(b.item_id)).length, noProj = bom.filter(b => !pj.has(b.project_id)).length
  log(`BOM 줄 ${bom.length} · ASSY ${projects.length}${noItem ? ` · 품목 없는 줄 ${noItem}` : ''}${noProj ? ` · ASSY 없는 줄 ${noProj}` : ''}`)
  warnEmpty('BOM', bom)
  if (!bom.length || !projects.length || !customers.length || !items.length) throw new Error('0건이 있어 지난 파일을 그대로 둠')
  if (DRY) return
  const lines = new Map()
  bom.forEach(b => { if (!lines.has(b.project_id)) lines.set(b.project_id, []); lines.get(b.project_id).push(b) })
  const byCode = (a, b) => String(a?.code || '').localeCompare(String(b?.code || ''))
  const cname = new Map(customers.map(c => [c.id, c.name]))
  const wb = XLSX.utils.book_new()
  addSheet(wb, 'ASSY 목록', [...projects].sort((a, b) => String(cname.get(a.customer_id) || '').localeCompare(String(cname.get(b.customer_id) || '')) || byCode(a, b)).map(p => ({
    '고객사': cname.get(p.customer_id) || '', 'ASSY': p.code || '', '품명': p.name || '', 'REV': p.rev || '', '상태': p.status || '', 'BOM 줄': (lines.get(p.id) || []).length })))
  // 고객사 → 줄. ASSY 가 지워진 줄도 빠뜨리지 않는다 (ASSY 칸만 빈다)
  const groups = new Map()
  bom.forEach(b => { const cid = pj.get(b.project_id)?.customer_id || b.customer_id; if (!groups.has(cid)) groups.set(cid, []); groups.get(cid).push(b) })
  for (const [cid, list] of [...groups.entries()].sort((a, b) => b[1].length - a[1].length)) {
    list.sort((a, b) => byCode(pj.get(a.project_id), pj.get(b.project_id)) || String(a.project_id).localeCompare(String(b.project_id)) || (a.seq ?? 1e9) - (b.seq ?? 1e9) || String(a.id).localeCompare(String(b.id)))
    addSheet(wb, `BOM ${cname.get(cid) || '기타'}`, list.map(b => {
      const p = pj.get(b.project_id) || {}, i = it.get(b.item_id) || {}, up = it.get(b.parent_item_id)
      return { 'ASSY': p.code || '', 'ASSY 품명': p.name || '', 'ASSY REV': p.rev || '', 'No': b.seq ?? '', 'LV': b.level ?? '', '바로 위 품번': up?.std_code || '', '품번': i.std_code || '(품목 없음)', 'JS코드': i.js_code || '', '품명': i.name || '',
        'BOM REV': b.item_rev || '', 'Edition': b.item_edition ?? '', '구분': i.id ? catOf(i) : '', '부서': i.dept || '', '제조사': i.manufacturer || '', '제조사품번': i.manufacturer_code || '', '단위': i.unit || '',
        '소요량': b.qty_per_unit == null ? '' : Number(b.qty_per_unit), '견적 제외': b.quote_excluded ? 'Y' : '', '제외 사유': b.exclude_memo || '', '메모': b.memo || '' }
    }))
  }
  return wb
}

// ─────────────────────────────────────────────
// 1) 수주대장
// ─────────────────────────────────────────────
async function backupOrders(sb) {
  const [ord, line, chg] = await Promise.all([
    readTable(sb, 'pm_order'), readTable(sb, 'pm_order_line'), readTable(sb, 'pm_order_change'),
  ])
  log(`수주대장 PO ${ord.length} · 품목 ${line.length} · 변경 ${chg.length}`)
  warnEmpty('수주대장 PO', ord)
  if (!ord.length || !line.length) throw new Error('0건 — 지난 파일을 그대로 둠')
  if (DRY) return
  const wb = XLSX.utils.book_new()
  addSheet(wb, '수주대장 PO', ord)
  addSheet(wb, '수주대장 품목', line)
  addSheet(wb, '변경 이력', chg)
  return wb
}

// ─────────────────────────────────────────────
// 2) 생산관리 — 화면 탭처럼 나눠 시트별로 (헤더가 달라서)
//    AX 주요호기 · AX Sub Assy · AX 3rd party · AX 하네스(HARN ASSY 줄별 진도) · Edwards · CSK · VM
//    주요호기 판별 = 포털과 같은 기본 목록 + 화면에서 바꾼 값(pm_main_pn)
//    3rd party = 업체 이름이 있고 호기 칸이 「10EA」 처럼 EA 로 끝나는 줄 (포털 isTpRow 와 같게)
//    시트마다 값이 하나도 없는 칸은 뺀다 · 자주 보는 칸을 앞으로
// ─────────────────────────────────────────────
const DEFAULT_MAIN_PNS = new Set(['110116240', '110132770', '110134250', '110140450', '110147240', '110153030', '110158840', '110167070',
  '110171800', '110171970', '110172280', '110173200', '110211211', '110214084', '110215107', '110226948',
  '110173680', '110208273', '110208360', '110219638'])
const normPn = (pn) => String(pn || '').trim().replace(/^AX-/i, '')
const isTpRow = (r) => !!r && !!String(r.company || '').trim() && !/^(axcelis|edwards)$/i.test(String(r.company).trim()) && /EA$/i.test(String(r.hogi || '').trim())
const FRONT = ['customer_code', 'company', 'third_party', 'pn', 'name', 'hogi', 'part', 'part2', 'part3', 'po_number', 'order_line', 'del_line', 'req_date', 'status', 'note', 'missing_parts']
function tidy(rows) {
  if (!rows.length) return { rows, cols: [] }
  const all = [...new Set(rows.flatMap(r => Object.keys(r)))]
  const used = all.filter(k => rows.some(r => r[k] !== null && r[k] !== undefined && r[k] !== '' && !(Array.isArray(r[k]) && !r[k].length)))
  const cols = [...FRONT.filter(k => used.includes(k)), ...used.filter(k => !FRONT.includes(k))]
  return { rows, cols }
}
const byDate = (a, b) => String(a.req_date || '9999').localeCompare(String(b.req_date || '9999')) || String(a.pn || '').localeCompare(String(b.pn || '')) || String(a.hogi || '').localeCompare(String(b.hogi || ''), 'ko', { numeric: true })

let HARN_ROWS = null, HARN_HIST = null   // 하네스 진도에서 만든 줄 — 생산관리 「AX 하네스」 시트에 같이 넣는다

async function backupProduction(sb) {
  const [prod, grp, tgt, ovr] = await Promise.all([
    readTable(sb, 'production'), readTable(sb, 'pm_prod_group').catch(() => []), readTable(sb, 'pm_prod_target').catch(() => []),
    readAll(() => sb.from('pm_main_pn').select('pn,is_main').order('pn'), 'pm_main_pn').catch(() => []),
  ])
  const OVR = new Map(ovr.map(r => [normPn(r.pn), !!r.is_main]))
  const isMain = (pn) => { const k = normPn(pn); return OVR.has(k) ? OVR.get(k) : DEFAULT_MAIN_PNS.has(k) }
  const cs = (r) => String(r.customer_code || '').toUpperCase()
  const ax = prod.filter(r => cs(r) === 'AX')
  const sheets = [
    ['AX 주요호기', ax.filter(r => !isTpRow(r) && isMain(r.pn))],
    ['AX Sub Assy', ax.filter(r => !isTpRow(r) && !isMain(r.pn))],
    ['AX 3rd party', ax.filter(r => isTpRow(r))],
    ['Edwards', prod.filter(r => cs(r) === 'ED')],
    ['CSK', prod.filter(r => cs(r) === 'CSK')],
    ['VM', prod.filter(r => cs(r) === 'VM')],
  ]
  const known = new Set(['AX', 'ED', 'CSK', 'VM'])
  const etc = prod.filter(r => !known.has(cs(r)))
  if (etc.length) sheets.push(['기타 고객사', etc])
  log(`생산관리 호기 ${prod.length} — ` + sheets.map(([n, r]) => `${n} ${r.length}`).join(' · ') + (HARN_ROWS ? ` · AX 하네스 ${HARN_ROWS.length}` : ''))
  warnEmpty('생산관리 호기', prod)
  if (!prod.length) throw new Error('0건 — 지난 파일을 그대로 둠')
  if (DRY) return
  const wb = XLSX.utils.book_new()
  for (const [i, [name, rows]] of sheets.entries()) {
    const t = tidy([...rows].sort(byDate))
    addSheet(wb, name, t.rows, t.cols.length ? t.cols : undefined)
    if (i === 2 && HARN_ROWS) { addSheet(wb, 'AX 하네스', HARN_ROWS); if (HARN_HIST) addSheet(wb, 'AX 하네스 이력 · 코멘트', HARN_HIST) }   // AX 탭들 다음에
  }
  if (grp.length) addSheet(wb, '그룹', grp)
  if (tgt.length) addSheet(wb, '대상 품번', tgt)
  return wb
}

// ─────────────────────────────────────────────
// 3) 하네스 진도 — HARN ASSY 탭과 같은 줄 · 같은 기준
//    줄: AXCELIS 진행 중 수주대장 줄 중 하네스(16…) · 생산관리 호기 안 붙은 줄 · 완료/취소 아님
//    공정: 하네스 공정관리 QR 스캔(harness_logs) · 공정 순서상 가장 뒤까지 간 공정 = 지금 공정
//    상태: 검사(또는 그 뒤 공정)까지 끝 = 재고 · 그 전 = 진행중 · 스캔 없음 = 미착수
// ─────────────────────────────────────────────
const STEPS = ['재단', '납땜', '제작', '검사', '포장', '출하', '납품']
const rank = (p) => { const i = STEPS.indexOf(p); return i < 0 ? STEPS.length : i }
const INSP = STEPS.indexOf('검사')

// HARN ASSY 이력 · 코멘트 — 포털과 같은 출처
//   PO 변경: purchase_orders.changes (줄 = cpo_id) · 확인/취소/코멘트: pm_po_notes (po_id = cpo_id)
const FIELD_LABEL = { plan_exc: 'Plan Exc', need_date: 'need date', promise_date: 'promise', qty_ordered: '수량', item_rev: 'SRev', item_brev: 'BRev', unit_price: '단가', status: '상태', division: '구분', item: '품번', new: '새 PO 줄' }
const mdd = (v) => (/^\d{4}-/.test(String(v || '')) ? `${String(v).slice(5, 7)}/${String(v).slice(8, 10)}` : (v ?? '-'))
function changeText(c) {
  if (c.field === 'plan_exc') return String(c.to || '').toUpperCase() === 'HOT' ? (String(c.from || '').toUpperCase() === 'HOT' ? 'HOT' : '신규 HOT') : `Plan Exc ${c.from || '-'} → ${c.to || '-'}`
  const f = /date/.test(c.field) ? mdd : (v) => (v ?? '-')
  return `${FIELD_LABEL[c.field] || c.field} ${f(c.from)} → ${f(c.to)}`
}
async function readHist(sb, cpoIds) {
  const ids = [...new Set(cpoIds.filter(Boolean).map(String))]
  const chg = {}, notes = {}
  for (const r of await readIn(sb, 'purchase_orders', 'id,changes,created_at', 'id', ids).catch(e => { log(`  … PO 변경 이력 못 읽음: ${e.message}`); return [] }))
    chg[String(r.id)] = { changes: Array.isArray(r.changes) ? r.changes : [], created: r.created_at || null }
  for (const n of await readIn(sb, 'pm_po_notes', 'id,po_id,kind,dept,body,by_name,created_at', 'po_id', ids).catch(e => { log(`  … 확인 · 코멘트 못 읽음: ${e.message}`); return [] }))
    (notes[String(n.po_id)] ||= []).push(n)
  return { chg, notes }
}

async function axLines(sb) {
  const rows = await readAll(() => sb.rpc('pm_ax_order_lines', { p_po_nos: null }).order('id'), '수주대장 줄(pm_ax_order_lines)')
  const items = {}
  for (const it of await readIn(sb, 'items', 'id,std_code,name', 'id', rows.map(r => r.item_id))) items[it.id] = it
  const prod = await readIn(sb, 'production', 'id,order_line_id', 'order_line_id', rows.map(r => r.id)).catch(() => [])
  const byProd = new Set(prod.map(r => r.order_line_id))
  return rows.map(r => ({ ...r, items: items[r.item_id] || null, in_prod: !!r.in_prod || byProd.has(r.id) }))
}

async function backupHarness(sb) {
  const lines = (await axLines(sb)).filter(p => !p.in_prod && pnOf(p.items?.std_code).startsWith('16') && p.status !== '완료' && p.status !== '취소')
  const logs = await readIn(sb, 'harness_logs', 'id,dwg_no,po,ord_ln,del_ln,process,started_at,ended_at,worker', 'po', [...new Set(lines.map(p => String(p.po_number || '').trim()))])
  const hist = await readHist(sb, lines.map(p => p.cpo_id))
  log(`하네스 진행 줄 ${lines.length} · 공정 스캔 ${logs.length} · 확인/코멘트 ${Object.values(hist.notes).flat().length}`)
  warnEmpty('하네스 진행 줄', lines)

  const byLine = new Map(), byDwg = new Map()
  for (const l of logs) {
    const po = P(l.po); if (!po) continue
    const k = N(l.ord_ln) ? `${po}|${N(l.ord_ln)}|${N(l.del_ln) || '1'}` : `${po}|${P(l.dwg_no)}`
    const m = N(l.ord_ln) ? byLine : byDwg
    if (!m.has(k)) m.set(k, []); m.get(k).push(l)
  }

  const out = [], raw = [], hrows = []
  for (const p of lines) {
    const list = byLine.get(`${P(p.po_number)}|${N(p.order_line)}|${N(p.del_line) || '1'}`) || byDwg.get(`${P(p.po_number)}|${P(pnOf(p.items?.std_code))}`) || []
    const work = list.filter(l => String(l.process || '').trim() && String(l.process).trim() !== '출도')
    const done = {}   // 공정 → 끝난 가장 최근 시각
    for (const l of work) {
      const n = String(l.process).trim(), t = l.ended_at
      if (t && (!done[n] || t > done[n])) done[n] = t
    }
    // 지금 공정 = 공정 순서상 가장 뒤 (HARN ASSY 와 같게)
    let cur = null
    for (const l of work) {
      const n = String(l.process).trim(); if (rank(n) >= STEPS.length) continue
      const t = l.ended_at || l.started_at || ''
      if (!cur || rank(n) > rank(cur.n) || (rank(n) === rank(cur.n) && t >= cur.t)) cur = { n, t, open: !l.ended_at, who: l.worker || '' }
    }
    const top = Math.max(-1, ...Object.keys(done).map(rank).filter(r => r < STEPS.length))
    const state = top >= INSP ? '재고' : work.length ? '진행중' : '미착수'
    const recent = work.reduce((m, l) => { const t = l.ended_at || l.started_at || ''; return t > m ? t : m }, '')
    const row = {
      '상태': state,
      'PO': p.po_number, 'Line': N(p.order_line), 'Del': N(p.del_line) || '1',
      '품번': pnOf(p.items?.std_code), '품명': p.items?.name || '', 'Rev': p.item_rev || '',
      '수량': Number(p.qty_ordered) || 0, '잔량': Number(p.qty_remaining) || 0,
      'promise': p.promise_date ? String(p.promise_date).slice(0, 10) : '',
      '불출': p.material_issued ? 'Y' : '',
      '지금 공정': cur ? `${cur.n} ${cur.open ? '진행 중' : '끝'}` : '',
      '지금 공정 작업자': cur?.who || '',
      '최근 스캔': hm(recent),
    }
    for (const s of ['재단', '납땜', '제작', '검사', '포장', '납품']) row[s] = done[s] ? hm(done[s]) : ''
    // 영업 · 제조 확인 · 코멘트
    const key = p.cpo_id ? String(p.cpo_id) : ''
    const ns = (hist.notes[key] || []).slice().sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))
    const lastAck = (d) => { const l = ns.filter(n => (n.kind === 'ack' || n.kind === 'unack') && n.dept === d).pop(); return l ? (l.kind === 'ack' ? `확인 ${hm(l.created_at)} ${l.by_name || ''}`.trim() : `취소 ${hm(l.created_at)}`) : '' }
    const cms = ns.filter(n => n.kind === 'comment')
    const lc = cms[cms.length - 1]
    row['영업 확인'] = lastAck('영업')
    row['제조 확인'] = lastAck('제조')
    row['코멘트 수'] = cms.length || ''
    row['최근 코멘트'] = lc ? `${hm(lc.created_at)} [${lc.dept || '-'}] ${lc.by_name || ''}: ${lc.body || ''}` : ''
    out.push(row)
    const base = { PO: p.po_number, Line: N(p.order_line), Del: N(p.del_line) || '1', '품번': pnOf(p.items?.std_code) }
    const ch = hist.chg[key]
    for (const c of (ch?.changes || []).filter(c => c && c.at)) hrows.push({ ...base, _t: String(c.at), '시각': hm(c.at), '종류': c.src === 'portal' ? '포털 수정' : 'PO 업로드', '부서': '', '작성자': c.by || '', '내용': changeText(c) + (c.reason ? ` (사유: ${c.reason})` : '') })
    if (ch?.created) hrows.push({ ...base, _t: String(ch.created), '시각': hm(ch.created), '종류': 'PO 줄 등록', '부서': '', '작성자': '', '내용': p.promise_date ? `promise ${mdd(String(p.promise_date).slice(0, 10))}` : '' })
    for (const n of ns) hrows.push({ ...base, _t: String(n.created_at), '시각': hm(n.created_at),
      '종류': n.kind === 'ack' ? '확인' : n.kind === 'unack' ? '확인 취소' : '코멘트', '부서': n.dept || '', '작성자': n.by_name || '', '내용': n.kind === 'ack' ? '✓ 확인' : (n.body || '') })
    for (const l of work) raw.push({ PO: p.po_number, Line: N(p.order_line), Del: N(p.del_line) || '1', '품번': pnOf(p.items?.std_code),
      '공정': String(l.process).trim(), '작업자': l.worker || '', '시작': hm(l.started_at), '끝': hm(l.ended_at) })
  }
  const order = { '재고': 0, '진행중': 1, '미착수': 2 }
  out.sort((a, b) => order[a['상태']] - order[b['상태']] || String(a.PO).localeCompare(String(b.PO)) || Number(a.Line) - Number(b.Line))
  HARN_ROWS = out
  hrows.sort((a, b) => String(a.PO).localeCompare(String(b.PO)) || Number(a.Line) - Number(b.Line) || String(b._t).localeCompare(String(a._t)))
  hrows.forEach(r => delete r._t)
  HARN_HIST = hrows
  const cnt = (s) => out.filter(r => r['상태'] === s).length
  log(`  재고 ${cnt('재고')} · 진행중 ${cnt('진행중')} · 미착수 ${cnt('미착수')}`)
  if (DRY) return

  const wb = XLSX.utils.book_new()
  const sum = [
    { '구분': '재고 (검사까지 끝)', '건수': cnt('재고') },
    { '구분': '진행중 (검사 전)', '건수': cnt('진행중') },
    { '구분': '미착수 (스캔 없음)', '건수': cnt('미착수') },
    { '구분': '합계', '건수': out.length },
    { '구분': '', '건수': '' },
    { '구분': `기준: ${ymd(kst())} 백업 시점 · 포털 HARN ASSY 탭과 같은 줄 · 하네스 공정관리 QR 스캔 기준`, '건수': '' },
    { '구분': '재고 = 검사(또는 그 뒤 공정)까지 「끝」으로 찍힌 줄 · 공정 칸 = 그 공정이 끝난 시각', '건수': '' },
    { '구분': 'NAS 파일은 사본 — 고쳐도 포털에는 반영되지 않음', '건수': '' },
  ]
  addSheet(wb, '요약', sum, ['구분', '건수'])
  addSheet(wb, '줄별 진도', out)
  addSheet(wb, '재고', out.filter(r => r['상태'] === '재고'))
  addSheet(wb, '이력 · 코멘트', hrows)
  addSheet(wb, '스캔 기록', raw)
  return wb
}

// ─────────────────────────────────────────────
;(async () => {
  if (!SUPABASE_KEY) { console.error('SUPABASE_KEY 환경변수가 없습니다'); process.exit(1) }
  const sb = createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { persistSession: false } })
  const day = ymd(kst()), stamp = day.replace(/-/g, '')
  const latestDir = path.join(NAS_DIR, '최신'), dayDir = path.join(NAS_DIR, day)
  log(DRY ? '── 확인만 (파일 안 만듦) ──' : LATEST_ONLY ? `── 최신본 → ${latestDir} ──` : `── 하루 백업 → ${dayDir} + 최신 ──`)
  if (!DRY) {
    if (!fs.existsSync(NAS_DIR)) { log(`  ✕ NAS 폴더에 접근할 수 없습니다: ${NAS_DIR} (네트워크 · 계정 확인)`); process.exit(1) }
    fs.mkdirSync(latestDir, { recursive: true })
    if (!LATEST_ONLY) fs.mkdirSync(dayDir, { recursive: true })
  }
  let fail = 0, busy = 0
  const okNames = [], failNames = []
  // 임시 이름으로 쓴 뒤 바꿔 끼운다 — 쓰다 끊겨도 반쪽 파일이 남지 않게 · 열려 있으면 건너뜀
  const put = (wb, file) => {
    const tmp = file + '.tmp.xlsx'
    XLSX.writeFile(wb, tmp, { compression: true })
    try { fs.renameSync(tmp, file) }
    catch (e) {
      try { fs.unlinkSync(tmp) } catch {}
      if (/EBUSY|EPERM|EACCES/.test(e.code || e.message)) { busy++; log(`  … ${path.basename(file)} 누가 열어 둠 — 이번엔 건너뜀`); return }
      throw e
    }
  }
  for (const [name, fn] of [['기준코드', backupItems], ['BOM', backupBom], ['수주대장', backupOrders], ['하네스진도', backupHarness], ['생산관리', backupProduction]]) {
    try {
      const wb = await fn(sb)
      if (DRY || !wb) { if (wb) okNames.push(name); continue }
      put(wb, path.join(latestDir, `${name}.xlsx`))
      if (!LATEST_ONLY) put(wb, path.join(dayDir, `${name}_${stamp}.xlsx`))
      okNames.push(name)
    } catch (e) { fail++; failNames.push(name); log(`  ✕ ${name} 실패: ${e.message}`) }
  }
  if (!DRY) {
    const stampTxt = `${new Date().toLocaleString('ko-KR')} ${LATEST_ONLY ? '최신' : '하루'} ${fail ? `실패 ${fail}` : '완료'}${busy ? ` · 열려 있어 건너뜀 ${busy}` : ''}`
    try { fs.writeFileSync(path.join(latestDir, '갱신시각.txt'), stampTxt + '\r\n') } catch {}
    if (!LATEST_ONLY) try { fs.appendFileSync(path.join(NAS_DIR, '백업기록.txt'), stampTxt + '\r\n') } catch {}
    // 포털 「데이터 백업」 화면에 마지막 NAS 백업을 보여 주려고 남긴다 (v4.312.1) — 하루 백업 · 최신 따로
    try {
      const key = LATEST_ONLY ? 'nas_backup_latest' : 'nas_backup_daily'
      const value = { at: new Date().toISOString(), ok: okNames, fail: failNames, busy, dir: LATEST_ONLY ? latestDir : dayDir }
      const { error } = await sb.from('pm_settings').upsert({ key, value, updated_at: value.at, updated_by: 'NAS 백업' }, { onConflict: 'key' })
      if (error) log(`  … 포털에 백업 기록 남기기 실패 (백업 파일은 그대로): ${error.message}`)
    } catch (e) { log(`  … 포털에 백업 기록 남기기 실패 (백업 파일은 그대로): ${e.message}`) }
  }
  log(fail ? `── 끝 (실패 ${fail}) ──` : '── 끝 ──')
  process.exit(fail ? 1 : 0)
})()
