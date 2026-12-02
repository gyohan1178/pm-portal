// JS 포털 휴대폰 알림 (v4.272.0) — 알림을 받아 띄우고, 누르면 포털의 그 화면을 연다
//   화면 파일을 저장(캐시)하지 않는다 — 포털이 열리는 방식은 그대로
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()))

self.addEventListener('push', (e) => {
  let d = {}
  try { d = e.data ? e.data.json() : {} } catch { d = { body: e.data ? e.data.text() : '' } }
  e.waitUntil(self.registration.showNotification(d.title || 'JS 포털', {
    body: d.body || '',
    tag: d.tag || undefined,
    renotify: !!d.tag,
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    data: { url: d.url || '/' },
  }))
})

self.addEventListener('notificationclick', (e) => {
  e.notification.close()
  const url = new URL((e.notification.data && e.notification.data.url) || '/', self.location.origin).href
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    for (const c of wins) {
      if (new URL(c.url).origin !== self.location.origin) continue
      await c.focus()
      try { await c.navigate(url) } catch { /* 못 옮기면 띄우기만 */ }
      return
    }
    await self.clients.openWindow(url)
  })())
})
