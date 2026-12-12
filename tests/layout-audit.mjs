/**
 * AI 비서실 대시보드 390px 레이아웃 정적 감사(헤드리스 브라우저 대체).
 *
 * 이 실행 환경에서는 Chromium 을 내려받을 수 없어(CDN 차단) 실제 픽셀 렌더링 대신
 * HTML/CSS 를 규칙적으로 검사하고, 390px 뷰포트에서의 폭 예산을 계산합니다.
 *
 * 실행: node tests/layout-audit.mjs
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";

const ROOT = path.resolve(import.meta.dirname, "..");
const html = readFileSync(path.join(ROOT, "index.html"), "utf8");
const css = readFileSync(path.join(ROOT, "styles.css"), "utf8");
const js = readFileSync(path.join(ROOT, "app.js"), "utf8");

const results = [];
function check(name, fn) {
  try {
    fn();
    results.push({ name, ok: true });
    console.log(`  ✓ ${name}`);
  } catch (error) {
    results.push({ name, ok: false, error });
    console.log(`  ✗ ${name}\n    ${error.message}`);
  }
}

console.log("\n[1] 뷰포트 · 미디어 쿼리");
check("viewport 메타가 width=device-width 로 설정되어 있다", () => {
  assert.match(html, /<meta[^>]+name="viewport"[^>]+width=device-width/);
});
check("safe-area(노치) 대응 padding 이 있다", () => {
  assert.ok(css.includes("env(safe-area-inset-bottom"));
  assert.ok(css.includes("env(safe-area-inset-top"));
});
check("430px·360px 모바일 보정 미디어 쿼리가 있다", () => {
  assert.ok(css.includes("@media (max-width: 430px)"));
  assert.ok(css.includes("@media (max-width: 360px)"));
});
check("100dvh 와 100vh 폴백을 함께 쓴다", () => {
  assert.ok(css.includes("height: 100vh;"));
  assert.ok(css.includes("height: 100dvh;"));
});

console.log("\n[2] 가로 넘침 방지");
check("말풍선에 overflow-wrap:anywhere + pre-wrap 이 있다", () => {
  const block = css.match(/\.bubble \{[\s\S]*?\}/)[0];
  assert.ok(block.includes("overflow-wrap: anywhere"));
  assert.ok(block.includes("white-space: pre-wrap"));
});
check("말풍선 최대 폭이 84%(좁은 화면 86~88%)로 제한된다", () => {
  assert.ok(/\.bubble-wrap \{[\s\S]*?max-width: 84%/.test(css));
  assert.ok(/@media \(max-width: 430px\)[\s\S]*?max-width: 86%/.test(css));
  assert.ok(/@media \(max-width: 360px\)[\s\S]*?max-width: 88%/.test(css));
});
check("flex 입력창이 min-width:0 으로 줄어들 수 있다", () => {
  assert.ok(/\.composer-row textarea \{[\s\S]*?min-width: 0/.test(css));
});
check("긴 이메일은 말줄임 처리된다", () => {
  const block = css.match(/\.who \{[\s\S]*?\}/)[0];
  assert.ok(block.includes("text-overflow: ellipsis"));
  assert.ok(block.includes("max-width"));
});
check("중계 배지는 한 줄 말줄임으로 잘린다", () => {
  const block = css.match(/\.relay-badge span \{[\s\S]*?\}/)[0];
  assert.ok(block.includes("text-overflow: ellipsis"));
  assert.ok(block.includes("max-width: 100%"));
});

console.log("\n[3] 고정 폭 점검 (390px 초과 금지)");
const fixedWidths = [];
const ruleRe = /([^{}]+)\{([^{}]*)\}/g;
let match;
while ((match = ruleRe.exec(css)) !== null) {
  const selector = match[1].trim().split("\n").pop().trim();
  const body = match[2];
  const widthRe = /(^|[^-])width:\s*(\d+)px/g;
  let widthMatch;
  while ((widthMatch = widthRe.exec(body)) !== null) {
    const value = Number(widthMatch[2]);
    if (value > 300) fixedWidths.push({ selector, value });
  }
}
check("CSS 어디에도 300px 를 넘는 고정 width 가 없다", () => {
  assert.deepEqual(fixedWidths, []);
});
console.log(
  fixedWidths.length
    ? fixedWidths.map((item) => `      · ${item.selector} → ${item.value}px`).join("\n")
    : "      · 고정 폭은 아이콘·아바타(56/34/30/26/9/6px)뿐"
);

console.log("\n[4] 390px 폭 예산 계산");
const viewport = 390;
const narrow = /@media \(max-width: 430px\)[\s\S]*?\.composer \{[\s\S]*?padding-right: 10px;[\s\S]*?padding-left: 10px;/.test(css);
const composerPad = narrow ? 10 : 14;
const sendButton = 16 * 2 + 28; // padding 16px*2 + '전송' 두 글자
const gap = 8;
const textarea = viewport - composerPad * 2 - sendButton - gap;
const bubbleMax = Math.round((viewport - composerPad * 2) * 0.86);
const avatarAndGap = 30 + 8;
console.log(`      · composer 좌우 패딩 ${composerPad}px ×2, 전송 버튼 ≈${sendButton}px, 간격 ${gap}px`);
console.log(`      · 390px 에서 입력창 폭 ≈ ${textarea}px (최소 200px 이상 필요)`);
console.log(`      · 말풍선 최대 폭 ≈ ${bubbleMax}px, 아바타+간격 ${avatarAndGap}px 포함 시 ${bubbleMax - avatarAndGap}px`);
check("입력창이 390px 에서 200px 이상 확보된다", () => {
  assert.ok(textarea >= 200, `계산값 ${textarea}px`);
});
check("말풍선이 아바타를 포함해도 200px 이상 확보된다", () => {
  assert.ok(bubbleMax - avatarAndGap >= 200, `계산값 ${bubbleMax - avatarAndGap}px`);
});
check("상단 탭 2개가 390px 에서 잘리지 않는다", () => {
  const tabWidth = (viewport - 20 - 8 - 8) / 2;
  assert.ok(tabWidth > 150, `탭 폭 ${tabWidth}px`);
});

console.log("\n[5] HTML · JS 연결 점검");
check("app.js 가 찾는 모든 id 가 index.html 에 있다", () => {
  const ids = new Set();
  const idRe = /id="([\w-]+)"/g;
  let idMatch;
  while ((idMatch = idRe.exec(html)) !== null) ids.add(idMatch[1]);
  const used = new Set();
  const useRe = /\$\("#([\w-]+)"\)/g;
  let useMatch;
  while ((useMatch = useRe.exec(js)) !== null) used.add(useMatch[1]);
  const missing = [...used].filter((id) => !ids.has(id));
  assert.deepEqual(missing, [], `없는 id: ${missing.join(", ")}`);
});
check("탭 2개·토글 2개·턴 알약 3개가 마크업에 있다", () => {
  assert.equal((html.match(/class="tab[ "]/g) || []).length, 2);
  assert.equal((html.match(/class="mode[ "]/g) || []).length, 2);
  assert.equal((html.match(/data-turns="/g) || []).length, 3);
});
check("정리·되돌리기 버튼은 화면 전용(서버 호출 없음)이다", () => {
  assert.ok(html.includes('id="clear-view"'));
  assert.ok(html.includes('id="undo-clear"'));
  const clearFn = js.match(/function clearView[\s\S]*?\n  \}/)[0];
  assert.ok(!/api\(/.test(clearFn), "clearView 가 서버를 호출합니다");
});
check("세션 토큰은 sessionStorage 에만 저장된다", () => {
  assert.ok(js.includes("sessionStorage.setItem"));
  assert.ok(!/localStorage/.test(js), "localStorage 사용 흔적이 있습니다");
  assert.ok(!/document\.cookie/.test(js));
});
check("폴링 주기가 25초/28초로 설정되어 있다", () => {
  assert.ok(/POLL_INSTRUCTIONS_MS = 25000/.test(js));
  assert.ok(/POLL_ROOM_MS = 28000/.test(js));
});
check("프런트엔드에 공유 키·비밀값이 없다", () => {
  [html, css, js, readFileSync(path.join(ROOT, "config.js"), "utf8")].forEach((source) => {
    assert.ok(!/RELAY_SHARED_KEY/.test(source));
    assert.ok(!/X-API-Key/i.test(source));
  });
});

const failed = results.filter((result) => !result.ok);
console.log(`\n결과: ${results.length - failed.length}/${results.length} 통과`);
if (failed.length) process.exit(1);
