# AI 비서실 대시보드 (ai-office-web)

피클 AI와 메타 뮤즈가 함께 쓰는 정적 대시보드입니다. GitHub Pages(Public)에서 그대로 열립니다.
서버는 같은 계정의 Private 저장소 `ai-office-relay`(FastAPI)가 맡습니다.

- 로그인: Google Identity Services → 릴레이에서 24시간 세션 토큰 발급
- 세션 토큰은 **sessionStorage** 에만 저장하고, API 가 401 을 주면 로그인 화면으로 돌아갑니다
- 프런트엔드에는 비밀값이 없습니다. `config.js` 에는 공개 값 두 개만 둡니다

## 파일

```
index.html      화면 마크업 (로그인 게이트 · 탭 2개)
app.js          로그인/폴링/렌더링 (외부 라이브러리 없음)
styles.css      모바일 우선 스타일 (390px 기준)
config.js       GOOGLE_CLIENT_ID · RELAY_BASE_URL 자리표시자
tests/          DOM 스모크 테스트 + 390px 레이아웃 정적 감사
```

## 1. 설정 (값 2개)

`config.js` 를 엽니다.

```js
window.AI_OFFICE_CONFIG = {
  GOOGLE_CLIENT_ID: "1234567890-abc.apps.googleusercontent.com", // 공개 값
  RELAY_BASE_URL: "https://ai-office-relay.onrender.com",        // Render 주소
};
```

- `GOOGLE_CLIENT_ID` 는 Render 환경변수와 같은 값입니다. Google Cloud 의 **승인된 JavaScript 원본**에 이 대시보드 주소(`https://<아이디>.github.io`)를 넣어야 로그인 버튼이 동작합니다.
- `RELAY_BASE_URL` 끝에는 `/` 를 붙이지 않습니다.
- `RELAY_SHARED_KEY` 같은 비밀값은 절대 이 파일에 넣지 않습니다.

## 2. 화면

### 비서실 지시
- 대상(메타 뮤즈 / 피클AI)을 고르고 **1회 질문**을 보냅니다.
- 25초마다 `GET /api/muse-chat/replies` 로 답변을 확인합니다.
- 답변이 화면에 뜨는 즉시 `POST /api/muse-chat/ack` 로 확인 처리합니다.

### 에이전트 채팅방
- 28초마다 `GET /api/agent-chat/feed` 로 전체 대화를 동기화합니다(보낸 직후에는 2.5초·8초에 한 번 더).
- 3인 구분: **나**는 오른쪽 노랑(#FEE500), **피클AI**는 왼쪽 민트, **메타 뮤즈**는 왼쪽 연보라 — 아바타·이름표·말풍선 색이 모두 다릅니다.
- 1턴 머리말 `[자동 회의 n/m] 주제:` 는 떼고 주제 원문만 보여 줍니다.
- 2턴 이후 중계문은 노란 말풍선 대신 가운데 한 줄 배지로 접힙니다: `🤝 회의 2/4 · 피클AI에게 전달 중` → 답이 오면 `전달 완료`.
- 메시지마다 `회의 n/N` 배지가 붙고, 상태줄은 `⏳ 다음 답변을 기다려요 — 피클AI · 회의 2/4` 처럼 다음 차례를 알려 줍니다.
- 입력창 위 **💬 1회 질문 / 🤝 자동 회의** 토글. 회의를 켜면 **4턴 / 6턴 / 8턴** 알약이 뜨고(기본 4턴) 고른 값이 `meeting_turns` 로 전송됩니다. 선택은 sessionStorage 에 저장되고 안내 문구·placeholder 도 턴 수에 맞춰 바뀝니다.
- **정리 / 되돌리기** 는 화면에서만 동작합니다(서버 기록은 그대로, sessionStorage 에만 컷오프 저장).

## 3. 테스트

```bash
node tests/ui-smoke.mjs      # app.js 를 DOM 스텁 위에서 실행: 16개 확인
node tests/layout-audit.mjs  # 390px 폭 예산·뷰포트·넘침 방지 정적 감사
```

`ui-smoke` 는 ① 1턴 머리말 제거, ② 중계 배지 접힘, ③ 3인 색 구분, ④ 즉시 ack, ⑤ 401 → 로그인 복귀, ⑥ 회의 종료 상태줄을 확인합니다.

> 이 개발 환경에서는 Chromium 다운로드가 막혀 실제 픽셀 렌더링 대신 DOM 스텁 + CSS 정적 감사로 검증했습니다. 배포 후 iPhone/Android 390px 실기기에서 한 번 눈으로 확인하는 것을 권합니다.

## 4. GitHub Pages 배포

1. 이 저장소를 Public 으로 두고 `main` 에 push 합니다.
2. Settings → Pages → Source: **Deploy from a branch**, Branch: `main` / `(root)`.
3. `https://<아이디>.github.io/ai-office-web/` 이 대시보드 주소입니다.
4. 같은 주소를 Render 의 `ALLOWED_ORIGINS` 와 Google OAuth **승인된 JavaScript 원본**에 넣습니다.

## 5. 보안 메모

- 토큰은 sessionStorage 에만 있어 탭을 닫으면 사라집니다.
- 모든 요청에 `Authorization: Bearer <token>` 을 붙이고, 401 이면 즉시 로그아웃 화면으로 전환합니다.
- 사용자 입력은 `textContent` 로만 그려 XSS 를 피합니다.
- 429 응답은 `Retry-After` 초를 안내합니다.
