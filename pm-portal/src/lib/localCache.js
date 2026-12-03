// 이 브라우저에 큰 목록을 잠깐 기억해 두는 곳 (v4.284.0)
//   수주대장처럼 열 때마다 2~3MB 를 받는 화면을 「직전 자료」로 먼저 띄우고 뒤에서 새로 받는다.
//   localStorage 는 5MB 한도라 IndexedDB 를 쓴다. 못 쓰는 브라우저(사생활 보호 창 등)면 조용히 없음 — 예전처럼 받기만 한다.
//   로그아웃하면 지운다 (Layout handleLogout). 열쇠에 사용자 id 를 넣어 다른 계정은 못 읽는다.
const DB = 'pm-cache', STORE = 'kv'
let dbP = null

function openDb() {
  if (dbP) return dbP
  dbP = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB, 1)
      req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE) }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => resolve(null)
      req.onblocked = () => resolve(null)
    } catch { resolve(null) }
  })
  return dbP
}

function run(mode, fn) {
  return openDb().then((db) => new Promise((resolve) => {
    if (!db) return resolve(null)
    try {
      const tx = db.transaction(STORE, mode)
      const out = fn(tx.objectStore(STORE))
      tx.oncomplete = () => resolve(out?.result ?? true)
      tx.onerror = () => resolve(null)
      tx.onabort = () => resolve(null)
    } catch { resolve(null) }
  }))
}

// 로그아웃으로 지운 뒤에는 이 창에서 다시 쓰지 않는다 — 늦게 도착한 저장이 지운 뒤에 다시 남지 않게 (새로고침하면 다시 씀)
let off = false
// { at, data } 또는 null
export const cacheGet = (key) => (off ? Promise.resolve(null) : run('readonly', (s) => s.get(key)).then((v) => (v && typeof v === 'object' && 'data' in v ? v : null)))
export const cacheSet = (key, data) => (off ? Promise.resolve(null) : run('readwrite', (s) => s.put({ at: Date.now(), data }, key)))
export const cacheDel = (key) => run('readwrite', (s) => s.delete(key))
export const cacheClear = () => { off = true; return run('readwrite', (s) => s.clear()) }
