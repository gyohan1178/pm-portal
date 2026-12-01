@echo off
chcp 65001 >nul
rem 포털 → NAS 최신본 덮어쓰기 (근무시간 30분마다) — pm-backup\최신\
cd /d "%~dp0.."
node scripts\nas_backup.cjs --latest >> "%~dp0nas_backup.log" 2>&1
