// 불량 · 파손 교환 접수 (v4.298.0 · 남기문 대리 건의서 2026-12-04)
//   사진 줄이기 · 올리기 · 보기 주소, 불량 A/S 요청서 출력, 처리 상태 계산
//   사진 저장 공간: pm-defect-photos (비공개 · 포털 사용자만) — SQL 불량교환접수_반영_261204.sql
import { supabase } from './supabase'

export const DEFECT_BUCKET = 'pm-defect-photos'
export const EX_TYPES = ['불량', '파손']
export const EX_RESULTS = ['교환', '수리', '폐기']
export const MAX_PHOTOS = 5
export const AS_REQUEST_TEXT = '첨부 사진 확인 후 교환 가능 여부와 회수 · 교환 일정을 회신 부탁드립니다.'

// 함수 · 칸이 아직 없을 때 (SQL 반영 전) — 화면은 안내만 하고 일반 요청은 그대로
//   함수가 없을 때(PGRST202)와 저장 공간이 없을 때만 — 다른 오류(칸 없음 등)는 그대로 보여 준다 (검토 261204)
export const isNoSql = (e) => /PGRST202|Could not find the function|Bucket not found/i.test(`${e?.code || ''} ${e?.message || ''}`)

const loadImg = (file) => new Promise((res, rej) => {
  const u = URL.createObjectURL(file), im = new Image()
  im.onload = () => { res(im); setTimeout(() => URL.revokeObjectURL(u), 1000) }
  im.onerror = () => { URL.revokeObjectURL(u); rej(new Error('사진을 읽지 못했습니다 — JPG · PNG 로 다시 골라 주세요')) }
  im.src = u
})
const toBlob = (c, q) => new Promise((res) => c.toBlob((b) => res(b), 'image/jpeg', q))

// 폰 사진(3~5MB)을 긴 변 1600px JPEG 로 — 장당 약 0.2~0.4MB. 사진 방향(EXIF)은 브라우저가 맞춰 그린다
export async function shrinkPhoto(file, max = 1600) {
  if (!file || !/^image\//.test(file.type || 'image/')) throw new Error('사진 파일만 넣을 수 있습니다')
  let src
  try { src = await createImageBitmap(file, { imageOrientation: 'from-image' }) } catch { src = await loadImg(file) }
  const w = src.width, h = src.height
  if (!w || !h) throw new Error('사진을 읽지 못했습니다 — 다른 사진으로 골라 주세요')
  const k = Math.min(1, max / Math.max(w, h))
  const c = document.createElement('canvas')
  c.width = Math.round(w * k); c.height = Math.round(h * k)
  const ctx = c.getContext('2d')
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height)
  ctx.drawImage(src, 0, 0, c.width, c.height)
  if (src.close) src.close()
  let b = await toBlob(c, 0.8)
  if (b && b.size > 900 * 1024) b = await toBlob(c, 0.62)
  if (!b) throw new Error('사진을 줄이지 못했습니다 — 다시 골라 주세요')
  return { blob: b, url: URL.createObjectURL(b), w: c.width, h: c.height, size: b.size, name: file.name || '사진.jpg' }
}

const uid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`)

// 줄인 사진들을 올리고 경로를 돌려준다 (YYYY-MM/무작위.jpg)
export async function uploadPhotos(photos) {
  const d = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 7)
  const paths = []
  for (const p of photos) {
    const path = `${d}/${uid()}.jpg`
    const { error } = await supabase.storage.from(DEFECT_BUCKET).upload(path, p.blob, { contentType: 'image/jpeg', upsert: false })
    if (error) throw error
    paths.push(path)
  }
  return paths
}

// 보기 주소 (1시간) — 경로 → 주소
export async function photoUrls(paths, sec = 3600) {
  const ps = [...new Set((paths || []).filter(Boolean))]
  if (!ps.length) return new Map()
  const { data, error } = await supabase.storage.from(DEFECT_BUCKET).createSignedUrls(ps, sec)
  if (error) throw error
  return new Map((data || []).filter((x) => x.signedUrl).map((x) => [x.path, x.signedUrl]))
}

// 처리 상태 — 미결 = 요청 수량 - 처리 수량
export function defectState(r) {
  const qty = Number(r.qty) || 0, done = Math.min(Number(r.ex_done_qty) || 0, qty), open = Math.max(qty - done, 0)
  const issued = Number(r.issued_qty) || 0
  if (r.status === '반려') return { qty, done, open: 0, issued, label: '반려' }   // 반려된 접수는 미결에서 뺀다
  const label = done >= qty && qty > 0 ? '종결' : done > 0 ? '일부 처리' : issued > 0 ? (r.ex_result === '수리' ? '수리 대기' : '교환품 대기') : '불출 전'
  return { qty, done, open, issued, label }
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const fmtN = (v) => Number(v || 0).toLocaleString('ko-KR')
const ymdDot = (t) => { const d = new Date(Date.parse(t) + 9 * 3600000).toISOString().slice(0, 10).split('-'); return `${d[0]}. ${d[1]}. ${d[2]}.` }

// 불량 A/S 요청서 HTML — 접수 한 건에 한 장. 수신 · 요청 사항은 출력 창에서 고쳐 쓸 수 있다 (화면에만 · 저장 안 함)
//   deptOf: 요청자 이름 → 계정 소속 부서 (v4.308.9 · 교한 12/8 — 예전엔 처리 부서 check_dept 를 붙여 늘 「구매자재팀」으로 나왔다)
export function asRequestHtml(list, urls, sender = '', deptOf = null) {
  const teamOf = (nm) => { const d = String(deptOf?.get(String(nm || '').trim()) || '').trim(); return d ? (d.endsWith('팀') ? d : d + '팀') : '' }
  const sheet = (r) => {
    const ph = (r.ex_photos || []).map((p) => urls.get(p)).filter(Boolean)
    const first = ph[0], rest = ph.slice(1)
    return `<section class="sheet">
  <div class="head"><h1>불량 A/S 요청서</h1><div class="meta">불량접수번호 <b>${esc(r.req_no)}</b><br>접수일 ${esc(ymdDot(r.created_at))}</div></div>
  <div class="info">
    <div><b>수신</b> <span contenteditable="true" class="ed">${esc(r.vendor_name || '해당 품목 담당 업체')}</span> A/S 담당자님</div>
    <div><b>발신</b> 진선테크 구매자재팀${sender ? ` ${esc(sender)}` : ''}</div>
    <div><b>유형</b> ${esc(r.ex_type)} 교환</div>
    <div><b>요청자</b> ${esc(r.requester || '-')}${teamOf(r.requester) ? ` (${esc(teamOf(r.requester))})` : ''}</div>
  </div>
  <table>
    <thead><tr><th style="width:30%">${esc(r.ex_type)} 사진</th><th>기준코드 / 품명</th><th style="width:24%">제조사 / 제조사품번</th><th class="c" style="width:11%">수량</th></tr></thead>
    <tbody><tr>
      <td class="ph">${first ? `<img src="${esc(first)}" alt="">` : '<span class="no">사진 없음</span>'}</td>
      <td><span class="mono">${esc(r.std_code || '-')}</span><br>${esc(r.item_name || '')}</td>
      <td>${esc(r.maker || '-')}<br><span class="mono">${esc(r.maker_code || '-')}</span></td>
      <td class="c b">${fmtN(r.qty)} ${esc(r.unit || '')}</td>
    </tr></tbody>
  </table>
  ${rest.length ? `<div class="more">${rest.map((u) => `<img src="${esc(u)}" alt="">`).join('')}</div>` : ''}
  <p class="txt"><b>접수 내용</b> ${esc(r.purpose || '')}${r.reason ? ` — ${esc(r.reason)}` : ''}</p>
  <p class="txt"><b>요청 사항</b> <span contenteditable="true" class="ed">${esc(AS_REQUEST_TEXT)}</span></p>
  <div class="sign"><span>작성</span><span>확인</span></div>
</section>`
  }
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>불량 A/S 요청서</title>
<style>
  *{font-family:'Malgun Gothic',sans-serif;box-sizing:border-box}
  body{padding:24px;color:#111;margin:0}
  .bar{position:sticky;top:0;background:#eef2ff;border:1px solid #c7d2fe;border-radius:8px;padding:8px 12px;margin-bottom:16px;font-size:13px;display:flex;gap:10px;align-items:center;flex-wrap:wrap}
  .bar button{font:bold 13px 'Malgun Gothic';background:#4f46e5;color:#fff;border:0;border-radius:6px;padding:7px 14px;cursor:pointer}
  .sheet + .sheet{break-before:page;page-break-before:always;margin-top:28px}
  .head{display:flex;justify-content:space-between;align-items:flex-end;border-bottom:2px solid #333;padding-bottom:8px;margin-bottom:6px;gap:12px}
  h1{font-size:22px;margin:0}
  .meta{font-size:12px;color:#444;text-align:right;line-height:1.6}
  .info{display:grid;grid-template-columns:1fr 1fr;gap:4px 18px;font-size:12px;margin:10px 0}
  .info b{display:inline-block;width:46px;color:#555}
  table{width:100%;border-collapse:collapse;font-size:12px;margin-top:8px}
  th,td{border:1px solid #999;padding:6px;text-align:left;vertical-align:top}
  th{background:#f0f0f0;font-size:11px}
  .c{text-align:center}.b{font-weight:bold}.mono{font-family:consolas,monospace}
  .ph img{width:100%;max-height:200px;object-fit:contain;display:block}
  .no{color:#b00;font-size:11px}
  .more{display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-top:6px}
  .more img{width:100%;max-height:240px;object-fit:contain;border:1px solid #ccc}
  .txt{font-size:12.5px;line-height:1.7;margin:10px 0 0}
  .txt b{display:inline-block;width:64px;color:#555}
  .ed{outline:1px dashed #a5b4fc;outline-offset:2px;border-radius:2px}
  .sign{display:flex;gap:40px;margin-top:26px;font-size:12px}
  .sign span{border-top:1px solid #999;padding-top:4px;width:120px;text-align:center}
  @media print{.bar{display:none}.ed{outline:0}body{padding:0}}
  @page{size:A4;margin:12mm}
</style></head><body>
<div class="bar"><button onclick="window.print()">🖨 인쇄</button><span>점선 칸(수신 · 요청 사항)은 눌러서 고쳐 쓸 수 있습니다 — 인쇄에만 반영되고 포털에는 저장되지 않습니다.</span></div>
${list.map(sheet).join('\n')}
</body></html>`
}

// 고른 교환 접수를 A/S 요청서로 연다 (사진 주소를 받아 넣는다)
//   창은 누르자마자 먼저 연다 (await 뒤에 열면 휴대폰 사파리가 팝업을 막음) — list 는 배열 또는 배열을 돌려주는 함수
export async function openAsRequest(listOrLoad, sender = '') {
  const win = window.open('', '_blank')
  if (!win) throw new Error('팝업이 차단되었습니다. 팝업 허용 후 다시 눌러 주세요')
  win.document.write('<p style="font-family:Malgun Gothic;padding:24px">사진 불러오는 중…</p>')
  try {
    const list = typeof listOrLoad === 'function' ? await listOrLoad() : listOrLoad
    if (!list?.length) throw new Error('A/S 요청서를 만들 교환 접수를 찾지 못했습니다')
    const urls = await photoUrls(list.flatMap((r) => r.ex_photos || []))
    // 요청자 소속 — 계정 부서 (pm_todo_people: 승인된 사람 이름 · 부서). 못 읽으면 팀 표시 없이
    const { data: ppl, error: pe } = await supabase.rpc('pm_todo_people')
    const deptOf = pe ? null : new Map((ppl || []).map((p) => [String(p.name || '').trim(), p.dept]))
    win.document.open(); win.document.write(asRequestHtml(list, urls, sender, deptOf)); win.document.close()
  } catch (e) { win.close(); throw e }
}
