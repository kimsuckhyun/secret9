// SECRET9_OFFLINE.html 생성기 — node tools/build-offline.mjs
// index.html + css/* + js/* + data/*.json 을 한 파일로 합친다 (서버 없이 file:// 로 실행 가능).
// 실시간 전용 부분(<!-- LIVE-ONLY --> 블록)은 제거하고, 실시간 모드는 비활성화로 표시된다.
import { readFileSync, writeFileSync } from 'node:fs';
const root = new URL('..', import.meta.url);
const read = (p) => readFileSync(new URL(p, root), 'utf8');

let html = read('index.html');
html = html.replace(/<!-- LIVE-ONLY[\s\S]*?<!-- \/LIVE-ONLY -->\s*/g, '');
html = html.replace(/<link rel="stylesheet" href="(css\/[^"]+)">/g, (_, p) => `<style>/* ${p} */\n${read(p)}</style>`);
const safe = (s) => s.replace(/<\/script/gi, '<\\/script');
html = html.replace(/<script src="(js\/[^"]+)"><\/script>/g, (_, p) => `<script>/* ${p} */\n${safe(read(p))}</script>`);
const data = { missions: JSON.parse(read('data/missions.json')), roles: JSON.parse(read('data/roles.json')), emergency: JSON.parse(read('data/emergency_missions.json')), words: JSON.parse(read('data/words.json')) };
const boot = `<script>/* 오프라인 단일 파일: 서버 없음 · LocalStorage 저장 · 실시간 모드 비활성 */\nwindow.S9_BUILD = { offlineOnly: true, built: ${JSON.stringify(new Date().toISOString())} };\nwindow.S9_DATA = ${safe(JSON.stringify(data))};</script>\n  `;
html = html.replace(/(<script>\/\* js\/ui\.js)/, boot + '$1');
const icon = 'data:image/svg+xml,' + encodeURIComponent(read('assets/icons/icon.svg').trim());
html = html.replace(/href="assets\/icons\/icon\.svg"/g, `href="${icon}"`);
html = html.replace('<title>SECRET 9 : 아무도 믿지 마라</title>', '<title>SECRET 9 : 아무도 믿지 마라 (오프라인)</title>');
if (/<script src=|href="css\//.test(html)) throw new Error('inline 실패: 남은 외부 참조가 있습니다');
writeFileSync(new URL('SECRET9_OFFLINE.html', root), html);
console.log('SECRET9_OFFLINE.html', (html.length / 1024).toFixed(1) + ' KB');
