// 품목 하나의 고객사 승인 제조사 · REV 이력 (v4.171.0) — 기준코드 DB 「품목 수정」 아래
//   AXCELIS Part Report 를 BOM 에 올릴 때 쌓인다 (pm_item_mfr · pm_item_rev)
//   v4.308.10 — 「+ 대체품 추가」: 리포트에 없는 대체품을 직접 넣는다 (pm_item_alt). 상태 승인 · ADR(받아야 씀)
import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { fetchItemMetaDetail, mfrTone, inApproved, realPn, CPS_INFO, addItemAlt, setItemAltStatus, deleteItemAlt } from '../lib/itemMeta'
import { useCanEdit, useMyProfile } from '../hooks/useProfile'
import { useConfirm } from './ux/ConfirmDialog'
import { toastError, toastSuccess } from '../lib/toast'

const d = (s) => s ? String(s).slice(2, 10).replace(/-/g, '/') : ''

export default function ItemMetaPanel({ item }) {
  const { data, isLoading, error } = useQuery({
    queryKey: ['itemMetaDetail', item?.id],
    queryFn: () => fetchItemMetaDetail(item.id),
    enabled: !!item?.id,
    staleTime: 30_000,
  })
  const canEdit = useCanEdit()
  const { data: me } = useMyProfile()
  const qc = useQueryClient()
  const [ask, confirmEl] = useConfirm()
  const [nf, setNf] = useState({ mfr: '', mfr_pn: '', status: '승인' })
  // 저장 뒤 — 이 품목 자세히 · 목록 · 검색의 승인 제조사도 새로
  const refresh = () => { qc.invalidateQueries({ queryKey: ['itemMetaDetail', item?.id] }); qc.invalidateQueries({ queryKey: ['itemMeta'], exact: false }) }
  const addMut = useMutation({
    mutationFn: () => addItemAlt(item.id, nf, me?.name),
    onSuccess: () => { toastSuccess(`대체품 ${nf.mfr_pn.trim()} 추가 (${nf.status === 'ADR' ? 'ADR 필요' : '승인'})`); setNf({ mfr: '', mfr_pn: '', status: '승인' }); refresh() },
    onError: (e) => toastError('대체품 추가 실패: ' + e.message),
  })
  const stMut = useMutation({
    mutationFn: ({ id, status }) => setItemAltStatus(id, status),
    onSuccess: refresh,
    onError: (e) => toastError('상태 저장 실패: ' + e.message),
  })
  const delMut = useMutation({
    mutationFn: (id) => deleteItemAlt(id),
    onSuccess: () => { toastSuccess('대체품을 지웠습니다'); refresh() },
    onError: (e) => toastError('지우기 실패: ' + e.message),
  })
  const delAlt = async (m) => {
    if (await ask({ title: '직접 등록한 대체품을 지울까요?', items: [`${m.mfr || '-'} ${m.mfr_pn}`], okText: '지우기', danger: true })) delMut.mutate(m.id)
  }
  if (!item?.id) return null
  const box = 'rounded-lg border border-slate-200 bg-white p-3'
  if (isLoading) return <div className={box + ' text-xs text-slate-400'} data-item-meta>승인 제조사 · REV 불러오는 중…</div>
  if (error) return <div className={box + ' text-xs text-rose-600'} data-item-meta>승인 제조사 · REV 를 불러오지 못했습니다 ({error.message})</div>
  if (data?.missingTable) return <div className={box + ' text-xs text-slate-400'} data-item-meta>승인 제조사 · REV 표가 아직 없습니다 (SQL 반영 전)</div>

  const act = (data?.mfrs || []).filter(m => m.active)
  const off = (data?.mfrs || []).filter(m => !m.active)
  const chk = inApproved(item, act)
  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-3" data-item-meta>
      <div className={box + ' lg:col-span-2'}>
        <div className="flex items-center gap-2 mb-2">
          <p className="text-xs font-bold text-slate-700">🏷 고객사 승인 제조사</p>
          <span className="text-[11px] text-slate-400">AXCELIS 리포트 기준 · 사용 금지 · 단종이 아니면 써도 되는 것 · 「직접」 = 손으로 넣은 대체품 (ADR 필요는 불출표 「대체」에 안 나옴)</span>
        </div>
        {data?.cps && (
          <p className="mb-2 text-[11px] text-slate-500" data-item-cps={data.cps.kind || ''}>
            <span className="font-semibold text-slate-600">CPS 구분 — </span>
            {data.cps.kind
              ? <><span className={`inline-block px-1.5 rounded border text-[11px] font-semibold ${CPS_INFO[data.cps.kind]?.cls}`}>{data.cps.kind} · {CPS_INFO[data.cps.kind]?.ko}</span> <span className="text-slate-400">{CPS_INFO[data.cps.kind]?.desc}</span></>
              : <span className="text-slate-400">문서는 있는데 체크를 못 읽음 ({data.cps.why || '-'})</span>}
            <span className="ml-1 text-slate-400">· {data.cps.file_name}{data.cps.prev_kind ? ` · 예전 ${data.cps.prev_kind}` : ''}</span>
          </p>
        )}
        {act.length === 0
          ? <p className="text-xs text-slate-400">기록 없음 — 이 품번이 들어 있는 AXCELIS 리포트(HTM)를 BOM 에 올리면 채워집니다.</p>
          : (
            <table className="w-full text-xs">
              <thead className="text-slate-400 border-b border-slate-100">
                <tr><th className="text-left py-1 px-1 font-semibold">상태</th><th className="text-left py-1 px-1 font-semibold">제조사</th><th className="text-left py-1 px-1 font-semibold">제조사품번</th><th className="text-left py-1 px-1 font-semibold">확인한 리포트 · 등록</th></tr>
              </thead>
              <tbody>
                {act.map((m, i) => {
                  const t = mfrTone(m.status)
                  const mine = item.manufacturer_code && String(item.manufacturer_code).trim().toUpperCase() === String(m.mfr_pn).trim().toUpperCase()
                  return (
                    <tr key={i} className="border-b border-slate-50" data-item-mfr={m.mfr_pn}>
                      <td className="py-1 px-1">{m.manual && canEdit
                        ? <select value={m.status === 'ADR' ? 'ADR' : '승인'} disabled={stMut.isPending} onChange={e => stMut.mutate({ id: m.id, status: e.target.value })} data-item-alt-status={m.mfr_pn}
                            className={`px-1 py-0.5 rounded-full border text-[11px] font-bold ${t.cls}`} title="직접 등록한 대체품 — 승인 · ADR 필요 바꾸기">
                            <option value="승인">승인</option><option value="ADR">ADR 필요</option>
                          </select>
                        : <span className={`inline-flex px-1.5 py-0.5 rounded-full border text-[11px] font-bold ${t.cls}`} title={m.status}>{t.label}</span>}</td>
                      <td className="py-1 px-1 text-slate-600">{m.mfr}</td>
                      <td className="py-1 px-1 font-mono font-semibold text-slate-800">{realPn(m.mfr_pn) ? m.mfr_pn : <span className="font-sans font-normal text-slate-400">품명대로 구매 (지정 품번 없음)</span>}
                        {mine && <span className="ml-1 text-[11px] px-1 rounded bg-indigo-50 text-indigo-600 font-bold font-sans">지금 대표</span>}</td>
                      <td className="py-1 px-1 text-slate-400">{m.manual
                        ? <span data-item-alt={m.mfr_pn}><span className="mr-1 px-1 rounded bg-slate-100 text-slate-500 font-bold">직접</span>{[m.created_by, d(m.created_at)].filter(Boolean).join(' · ')}
                            {canEdit && <button type="button" onClick={() => delAlt(m)} disabled={delMut.isPending} title="직접 등록한 대체품 지우기" className="ml-1.5 text-slate-300 hover:text-rose-500">✕</button>}</span>
                        : [m.src_code, m.src_ver && `품목 ${m.src_ver}`, d(m.last_seen)].filter(Boolean).join(' · ')}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          )}
        {chk === 'none' && <p className="mt-2 text-[11px] font-semibold text-amber-700" data-item-mfr-warn>⚠ 품목에 적힌 제조사품번 「{item.manufacturer_code}」 이 승인 목록에 없습니다 — 고객사 승인 제조사인지 확인하세요</p>}
        {chk === 'dnu' && <p className="mt-2 text-[11px] font-semibold text-rose-600" data-item-mfr-warn>⚠ 품목에 적힌 제조사품번이 고객사 「사용 금지」 입니다</p>}
        {chk === 'adr' && <p className="mt-2 text-[11px] font-semibold text-amber-700" data-item-mfr-warn>⚠ 품목에 적힌 제조사품번은 「ADR 필요」로 등록돼 있습니다 — 고객사 ADR 을 받은 뒤 「승인」으로 바꿔 주세요</p>}
        {canEdit && (
          <form className="mt-2 flex flex-wrap items-center gap-1.5" data-item-alt-add
            onSubmit={e => { e.preventDefault(); if (nf.mfr_pn.trim() && !addMut.isPending) addMut.mutate() }}>
            <input value={nf.mfr} onChange={e => setNf(f => ({ ...f, mfr: e.target.value }))} placeholder="제조사" className="w-32 px-2 py-1 text-xs rounded border border-slate-200" />
            <input value={nf.mfr_pn} onChange={e => setNf(f => ({ ...f, mfr_pn: e.target.value }))} placeholder="대체 제조사품번" className="w-44 px-2 py-1 text-xs font-mono rounded border border-slate-200" />
            <select value={nf.status} onChange={e => setNf(f => ({ ...f, status: e.target.value }))} className="px-1.5 py-1 text-xs rounded border border-slate-200" title="고객사 승인 받은 것 · ADR 받아야 쓰는 것">
              <option value="승인">승인</option><option value="ADR">ADR 필요</option>
            </select>
            <button type="submit" disabled={!nf.mfr_pn.trim() || addMut.isPending} className="px-2.5 py-1 text-xs font-bold rounded border border-violet-300 text-violet-700 bg-white hover:bg-violet-50 disabled:opacity-40">+ 대체품 추가</button>
          </form>
        )}
        {confirmEl}
        {chk === 'obs' && <p className="mt-2 text-[11px] font-semibold text-amber-700" data-item-mfr-warn>⚠ 품목에 적힌 제조사품번은 제조사 단종입니다 — 다른 승인 제조사를 검토하세요</p>}
        {off.length > 0 && (
          <details className="mt-2 text-[11px] text-slate-500">
            <summary className="cursor-pointer">최신 리포트에서 빠진 제조사 {off.length}건</summary>
            <ul className="mt-1 space-y-0.5">{off.map((m, i) => <li key={i} className="font-mono">{m.mfr} · {m.mfr_pn} <span className="font-sans text-slate-400">({m.status || '-'} · {d(m.off_on)} 빠짐)</span></li>)}</ul>
          </details>
        )}
        {data?.same?.length > 0 && (
          <div className="mt-2 text-[11px] text-slate-500" data-item-same-mpn>
            <span className="font-semibold text-slate-600">같은 제조사품번을 승인 목록에 가진 다른 품번 — </span>
            {data.same.slice(0, 8).map((x, i) => <span key={i} className="mr-2 font-mono">{x.code}<span className="font-sans text-slate-400"> ({x.mfr_pn})</span></span>)}
          </div>
        )}
      </div>
      <div className={box}>
        <p className="text-xs font-bold text-slate-700 mb-2">📚 REV 이력</p>
        {(data?.revs || []).length === 0
          ? <p className="text-xs text-slate-400">기록 없음</p>
          : (
            <ul className="space-y-1 text-xs" data-item-revs>
              {data.revs.map((r, i) => (
                <li key={i} className="flex items-center gap-2">
                  <span className={`font-mono font-bold ${i === 0 ? 'text-violet-700' : 'text-slate-500'}`}>{r.ver}</span>
                  {i === 0 && <span className="text-[11px] px-1 rounded bg-violet-50 text-violet-700 font-bold">최신</span>}
                  <span className="text-[11px] text-slate-400 truncate">{r.first_seen ? `${r.src_code || ''} · ${d(r.first_seen)}부터` : '예전에 올린 BOM 에 적힌 REV'}</span>
                </li>
              ))}
            </ul>
          )}
      </div>
    </div>
  )
}
