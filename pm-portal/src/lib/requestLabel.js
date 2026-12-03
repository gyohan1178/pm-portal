// 자재요청 → ZM400 라벨 (v4.81.0)
//   출고 라벨(lib/labelZpl.js)과 같은 모양 — NO · 위치 · 품번 · 제조사 · 제조사품번 · 수량
//   NO 는 「🖨 출력」 요청서의 번호와 같다 (요청서 인쇄 함수 pm_request_print 의 순서 = 위치순)
//   빠지는 줄: 기준코드 없는 줄(품명만 적은 요청) · 위치가 「라벨」인 라벨/스티커류 · 수량 0
//   수량: 불출한 줄은 불출 수량, 아직이면 요청 수량
//   묶음별 (v4.286.0, 2026-12-03 교한) — 요청(요청번호)마다 따로: 번호는 묶음마다 1부터, 묶음이 둘 이상이면 묶음 앞에 구분 라벨 1장
//   (요청서도 묶음마다 한 장씩 — 같은 번호)

// 인쇄 줄을 요청번호 묶음으로 — 묶음 순서는 화면에서 고른 순서, 묶음 안은 인쇄 함수 순서(위치순) 그대로
export function groupPrintRows(printRows, checked) {
  const order = []
  for (const c of checked || []) if (c?.req_no != null && !order.includes(c.req_no)) order.push(c.req_no)
  const by = new Map()
  for (const r of printRows || []) {
    if (!by.has(r.req_no)) { by.set(r.req_no, []); if (!order.includes(r.req_no)) order.push(r.req_no) }
    by.get(r.req_no).push(r)
  }
  return order.filter((k) => by.has(k)).map((req_no) => ({ req_no, rows: by.get(req_no) }))
}

export function requestLabelRows(printRows, checked) {
  const byKey = new Map((checked || []).map((c) => [`${c.req_no}|${c.std_code}`, c]))
  const groups = groupPrintRows(printRows, checked)
  const many = groups.length > 1
  const d = new Date(), date = `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`
  const labels = [], skipped = []
  groups.forEach((g, gi) => {
    const items = []
    g.rows.forEach((r, i) => {
      const c = byKey.get(`${r.req_no}|${r.std_code}`)
      const issued = Number(c?.issued_qty) || 0
      const qty = issued > 0 ? issued : Number(r.qty) || 0
      const why = !String(r.std_code || '').trim() ? '기준코드 없음'
        : String(r.location || '').trim() === '라벨' ? '라벨류'
        : !(qty > 0) ? '수량 0' : ''
      if (why) { skipped.push({ no: many ? `${gi + 1}-${i + 1}` : i + 1, code: r.std_code || r.item_name || '', why }); return }
      items.push({
        no: i + 1, std_code: r.std_code, labelQty: qty, item_id: c?.item_id || r.item_id || null,
        maker: r.maker || '', makerPn: r.maker_code || '', location: r.location || '', group: gi + 1,
      })
    })
    if (!items.length) return
    // 묶음 구분 라벨 — 라벨 글꼴에 한글이 없을 수 있어 영문 · 숫자만 (lib/labelZpl headerLabelZpl)
    if (many) {
      const h = g.rows[0] || {}
      labels.push({
        head: true, title: `MR ${gi + 1}/${groups.length}`, date, code: String(g.req_no || ''), rev: '',
        name: [h.product_code, h.unit_no].filter(Boolean).join(' '), units: null, po: '',
        items: `${items.length} LABELS`, range: `NO 1-${g.rows.length}`, group: gi + 1,
      })
    }
    labels.push(...items)
  })
  return { labels, skipped, groups: groups.length }
}

// Zebra Browser Print 로 보내기 — 성공하면 resolve, 아니면 알기 쉬운 문구로 reject
export function sendZplToPrinter(zpl) {
  return new Promise((resolve, reject) => {
    const BP = typeof window !== 'undefined' ? window.BrowserPrint : null
    if (!BP) { reject(new Error('Zebra Browser Print가 설치/실행되어 있지 않습니다. (PC에 설치 후 재시도)')); return }
    BP.getDefaultDevice('printer', (device) => {
      if (!device) { reject(new Error('기본 프린터를 찾을 수 없습니다. Browser Print에서 ZM400을 등록하세요.')); return }
      device.send(zpl, () => resolve(), (err) => reject(new Error('라벨 전송 실패: ' + err)))
    }, (err) => reject(new Error('프린터 연결 실패: ' + err)))
  })
}
