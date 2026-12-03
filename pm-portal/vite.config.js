import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Cloudflare Pages SPA (v4.288.0)
//   맨 위에 404.html 이 없으면 Cloudflare 가 「한 화면짜리 앱」으로 보고, 없는 경로(/flow · /board 등)에
//   index.html 을 200(정상)으로 준다 → React Router 가 경로 처리.
//   예전엔 index.html 을 404.html 로 복사해 같은 화면을 404 응답으로 줬다 — 화면은 떴지만
//   알림 링크 · 카카오 로그인 복귀 · 미리보기 같은 곳에서 「없는 페이지」로 보였다.
export default defineConfig({
  plugins: [react()],
  base: '/',
})
