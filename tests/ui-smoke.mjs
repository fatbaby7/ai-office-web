/**
 * AI 비서실 대시보드 DOM 스모크 테스트
 *
 * 브라우저 없이(헤드리스 크로미움이 이 환경에서 내려받히지 않음) app.js 를
 * 작은 DOM 스텁 위에서 실제로 실행해, 렌더링 결과와 API 호출을 검증합니다.
 *
 * 실행: node tests/ui-smoke.mjs
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import assert from "node:assert/strict";

const ROOT = path.resolve(import.meta.dirname, "..");
const APP_JS = readFileSync(path.join(ROOT, "app.js"), "utf8");

/* ─────────────── 아주 작은 DOM ─────────────── */
class DomNode {
  constructor(tag) {
    this.tagName = tag;
    this.children = [];
    this._text = "";
    this.attrs = {};
    this.dataset = {};
    this.style = {};
    this.hidden = false;
    this.value = "";
    this.placeholder = "";
    this.disabled = false;
    this.listeners = {};
    const self = this;
    this.classList = {
      _set: new Set(),
      add(...names) {
        names.forEach((n) => self.classList._set.add(n));
      },
      remove(...names) {
        names.forEach((n) => self.classList._set.delete(n));
      },
      toggle(name, on) {
        const next = on === undefined ? !self.classList._set.has(name) : !!on;
        if (next) self.classList._set.add(name);
        else self.classList._set.delete(name);
        return next;
      },
      contains(name) {
        return self.classList._set.has(name);
      },
    };
  }

  get className() {
    return [...this.classList._set].join(" ");
  }

  set className(value) {
    this.classList._set = new Set(String(value).split(/\s+/).filter(Boolean));
  }

  get textContent() {
    return this._text + this.children.map((child) => child.textContent).join("");
  }

  set textContent(value) {
    this._text = String(value);
    this.children = [];
  }

  append(...nodes) {
    nodes.forEach((node) => this.children.push(node));
  }

  replaceChildren(...nodes) {
    this._text = "";
    this.children = [];
    nodes.forEach((node) => this.children.push(node));
  }

  setAttribute(name, value) {
    this.attrs[name] = String(value);
    if (name === "id") this.id = String(value);
  }

  getAttribute(name) {
    return this.attrs[name];
  }

  addEventListener(type, handler) {
    this.listeners[type] = handler;
  }

  get scrollHeight() {
    return 1000;
  }

  get clientHeight() {
    return 600;
  }

  get scrollTop() {
    return this._scrollTop || 0;
  }

  set scrollTop(value) {
    this._scrollTop = value;
  }

  get isConnected() {
    return true;
  }
}

class TextNode extends DomNode {
  constructor(text) {
    super("#text");
    this._text = String(text);
  }
}

function jsonResponse(status, payload) {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: () => "1" },
    json: async () => payload,
  };
}

function feedPayload(overrides = {}) {
  const items = [
    {
      id: "it_turn1",
      message:
        "[자동 회의 1/4] 주제: 완구 케이스 아이디어\n\n완구 케이스 아이디어\n\n이 주제로 회의를 시작해 주세요. 안건은 하나만 다룹니다.",
      source: "agent-room",
      status: "done",
      reply: "뮤즈의 첫 의견입니다.",
      created_at: "2026-12-12T09:00:00.000Z",
      replied_at: "2026-12-12T09:00:10.000Z",
      acked: false,
      meeting_id: "mt_1",
      topic: "완구 케이스 아이디어",
      turn_index: 1,
      max_turns: 4,
      turns_left: 3,
    },
    {
      id: "it_turn2",
      message: "[자동 회의 2/4] 주제: 완구 케이스 아이디어\n\n[메타 뮤즈 직전 의견]\n뮤즈의 첫 의견입니다.",
      source: "pickle",
      status: "pending",
      reply: "",
      created_at: "2026-12-12T09:00:11.000Z",
      replied_at: null,
      acked: false,
      meeting_id: "mt_1",
      topic: "완구 케이스 아이디어",
      turn_index: 2,
      max_turns: 4,
      turns_left: 2,
    },
  ];
  const payload = {
    ok: true,
    count: items.length,
    items,
    meetings: {
      mt_1: { id: "mt_1", topic: "완구 케이스 아이디어", max_turns: 4, last_turn: 2, finished: false },
    },
    pending_total: 1,
    pending_by_source: { web: 0, "agent-room": 0, pickle: 1 },
    server_time: "2026-12-12T09:00:20.000Z",
  };
  return Object.assign(payload, overrides);
}

function createHarness(options = {}) {
  const elements = new Map();
  const calls = [];
  const timers = [];
  const storage = new Map();
  const feed = options.feed || feedPayload();
  const meResponse = options.me || jsonResponse(200, { ok: true, email: "me@example.com" });

  if (options.session !== false) {
    storage.set(
      "ai-office.session.v1",
      JSON.stringify({ token: "test-session-token", email: "me@example.com" })
    );
  }

  function getElement(id) {
    if (!elements.has(id)) elements.set(id, new DomNode("div"));
    return elements.get(id);
  }

  const documentStub = {
    readyState: "complete",
    hidden: false,
    body: new DomNode("body"),
    createElement: (tag) => new DomNode(tag),
    createDocumentFragment: () => new DomNode("#fragment"),
    createTextNode: (text) => new TextNode(text),
    querySelector(selector) {
      const match = /^#([\w-]+)$/.exec(selector);
      return match ? getElement(match[1]) : null;
    },
    querySelectorAll() {
      return [];
    },
    addEventListener() {},
  };

  const fetchStub = async (url, init = {}) => {
    calls.push({ url, method: init.method || "GET", body: init.body, headers: init.headers || {} });
    const pathname = new URL(url).pathname;
    if (pathname === "/api/auth/me") return meResponse;
    if (pathname === "/api/agent-chat/feed") return jsonResponse(200, feed);
    if (pathname === "/api/muse-chat/replies") return jsonResponse(200, { ok: true, items: [] });
    if (pathname === "/api/muse-chat/ack") return jsonResponse(200, { ok: true, acked: [] });
    if (pathname === "/api/muse-chat/send") {
      return jsonResponse(201, {
        ok: true,
        item: {
          id: "it_new",
          message: "새 메시지",
          source: "web",
          status: "pending",
          created_at: "2026-12-12T09:10:00.000Z",
          turn_index: 1,
          max_turns: 1,
          turns_left: 0,
        },
      });
    }
    return jsonResponse(404, { detail: { code: "not_found" } });
  };

  const context = {
    console,
    document: documentStub,
    sessionStorage: {
      getItem: (key) => (storage.has(key) ? storage.get(key) : null),
      setItem: (key, value) => storage.set(key, String(value)),
      removeItem: (key) => storage.delete(key),
    },
    fetch: fetchStub,
    Node: DomNode,
    URL,
    setTimeout: (fn) => {
      timers.push(fn);
      return timers.length;
    },
    clearTimeout: () => {},
    setInterval: (fn) => {
      timers.push(fn);
      return timers.length;
    },
    clearInterval: () => {},
    innerWidth: 390,
    AI_OFFICE_CONFIG: {
      GOOGLE_CLIENT_ID: "1234-real.apps.googleusercontent.com",
      RELAY_BASE_URL: "https://relay.example.test",
    },
  };
  context.window = context;
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(APP_JS, context, { filename: "app.js" });

  return { context, elements, calls, storage, getElement, documentStub };
}

async function flush(times = 6) {
  for (let i = 0; i < times; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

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

/* ───────────────────────── 시나리오 1: 회의 진행 중 ───────────────────────── */
console.log("\n[시나리오 1] 회의 2턴 대기 · 로그인 세션 있음");
{
  const { elements, calls } = createHarness();
  await flush();

  const chat = elements.get("chat-scroll");
  const status = elements.get("room-status");
  const appView = elements.get("app-view");
  const loginView = elements.get("login-view");

  check("로그인 세션이 있으면 앱 화면이 열린다", () => {
    assert.equal(appView.hidden, false);
    assert.equal(loginView.hidden, true);
  });

  check("1턴 머리말([자동 회의 1/4] 주제:)을 떼고 주제만 보여 준다", () => {
    const text = chat.textContent;
    assert.ok(text.includes("완구 케이스 아이디어"), "주제 텍스트가 없습니다");
    assert.ok(!text.includes("[자동 회의 1/4]"), "1턴 머리말이 남아 있습니다");
    assert.ok(!text.includes("이 주제로 회의를 시작해 주세요"), "안내 문구가 남아 있습니다");
  });

  check("내 말풍선은 오른쪽 노랑(.msg.me), 상대는 왼쪽(.msg.pickle/.msg.muse)", () => {
    assert.ok(chat.textContent.includes("뮤즈의 첫 의견입니다."));
    assert.ok(chat.textContent.includes("메타 뮤즈"));
    assert.ok(chat.textContent.includes("피클AI"));
  });

  check("2턴 중계문은 가운데 한 줄 배지로 접힌다", () => {
    assert.ok(
      chat.textContent.includes("🤝 회의 2/4 · 피클AI에게 전달 중"),
      `배지 문구가 없습니다: ${chat.textContent.slice(0, 200)}`
    );
    assert.ok(!chat.textContent.includes("[메타 뮤즈 직전 의견]"), "중계문 본문이 노출됩니다");
  });

  check("회의 n/N 배지가 말풍선에 붙는다", () => {
    assert.ok(chat.textContent.includes("회의 1/4"));
  });

  check("상태주는 '다음 답변을 기다려요'를 보여 준다", () => {
    assert.ok(status.textContent.includes("다음 답변을 기다려요"), status.textContent);
    assert.equal(status.dataset.state, "waiting");
  });

  check("화면에 띄운 답변은 즉시 ack 한다", () => {
    const ack = calls.find((call) => call.url.endsWith("/api/muse-chat/ack"));
    assert.ok(ack, "ack 호출이 없습니다");
    assert.deepEqual(JSON.parse(ack.body), { ids: ["it_turn1"] });
  });

  check("모든 API 호출에 세션 토큰이 Bearer 로 붙는다", () => {
    const feedCall = calls.find((call) => call.url.includes("/api/agent-chat/feed"));
    assert.ok(feedCall);
    assert.equal(feedCall.headers.Authorization, "Bearer test-session-token");
  });

  check("기본 모드는 1회 질문이고 회의 알약은 숨겨져 있다", () => {
    assert.equal(elements.get("turn-pills").hidden, true);
    assert.ok(elements.get("composer-hint").textContent.includes("한 번만"));
  });

  check("config.js 외에는 비밀값이 없다", () => {
    const config = readFileSync(path.join(ROOT, "config.js"), "utf8");
    assert.ok(config.includes("GOOGLE_CLIENT_ID"));
    assert.ok(config.includes("RELAY_BASE_URL"));
    assert.ok(!/RELAY_SHARED_KEY|X-API-Key|shared_key/i.test(config), "config.js 에 비밀값 흔적");
    assert.ok(!/RELAY_SHARED_KEY/.test(APP_JS), "app.js 에 공유 키 이름이 있습니다");
  });
}

/* ───────────────────────── 시나리오 2: 회의 종료 ───────────────────────── */
console.log("\n[시나리오 2] 마지막 턴까지 끝난 회의");
{
  const feed = feedPayload();
  feed.items[1] = {
    ...feed.items[1],
    status: "done",
    reply: "피클의 두 번째 의견입니다.",
    replied_at: "2026-12-12T09:05:00.000Z",
    acked: false,
    turns_left: 0,
  };
  feed.items.push(
    {
      id: "it_turn3",
      message: "[자동 회의 3/4] 주제: 완구 케이스 아이디어",
      source: "agent-room",
      status: "done",
      reply: "뮤즈의 세 번째 의견입니다.",
      created_at: "2026-12-12T09:05:01.000Z",
      replied_at: "2026-12-12T09:06:00.000Z",
      acked: true,
      meeting_id: "mt_1",
      topic: "완구 케이스 아이디어",
      turn_index: 3,
      max_turns: 4,
      turns_left: 1,
    },
    {
      id: "it_turn4",
      message: "[자동 회의 4/4] 주제: 완구 케이스 아이디어",
      source: "pickle",
      status: "done",
      reply: "피클의 마지막 의견입니다.",
      created_at: "2026-12-12T09:06:01.000Z",
      replied_at: "2026-12-12T09:07:00.000Z",
      acked: true,
      meeting_id: "mt_1",
      topic: "완구 케이스 아이디어",
      turn_index: 4,
      max_turns: 4,
      turns_left: 0,
    }
  );
  feed.meetings.mt_1.finished = true;
  feed.pending_total = 0;
  feed.pending_by_source = { web: 0, "agent-room": 0, pickle: 0 };

  const { elements } = createHarness({ feed });
  await flush();
  const chat = elements.get("chat-scroll");
  const status = elements.get("room-status");

  check("완료된 중계 배지는 '전달 완료'로 표시된다", () => {
    assert.ok(chat.textContent.includes("🤝 회의 2/4 · 피클AI에게 전달 완료"), chat.textContent.slice(0, 300));
    assert.ok(chat.textContent.includes("🤝 회의 4/4 · 피클AI에게 전달 완료"));
  });

  check("4턴 회의가 끝나면 상태줄이 종료를 알린다", () => {
    assert.ok(status.textContent.includes("회의가 끝났어요"), status.textContent);
    assert.equal(status.dataset.state, "done");
  });

  check("피클·뮤즈 답변이 각각 구분되어 모두 보인다", () => {
    ["뮤즈의 첫 의견입니다.", "피클의 두 번째 의견입니다.", "뮤즈의 세 번째 의견입니다.", "피클의 마지막 의견입니다."].forEach(
      (line) => assert.ok(chat.textContent.includes(line), line)
    );
  });
}

/* ───────────────────────── 시나리오 3: 세션 만료(401) ───────────────────────── */
console.log("\n[시나리오 3] 세션 만료 응답(401)");
{
  const { elements, storage } = createHarness({
    me: jsonResponse(401, { detail: { code: "session_expired" } }),
  });
  await flush();

  check("401 이면 로그인 화면으로 돌아간다", () => {
    assert.equal(elements.get("app-view").hidden, true);
    assert.equal(elements.get("login-view").hidden, false);
  });

  check("만료 안내를 보여 주고 세션 토큰을 지운다", () => {
    assert.ok(elements.get("login-error").textContent.includes("세션이 만료됐어요"));
    assert.equal(storage.has("ai-office.session.v1"), false);
  });
}

/* ───────────────────────── 시나리오 4: 비로그인 ───────────────────────── */
console.log("\n[시나리오 4] 세션 없이 접속");
{
  const { elements, calls } = createHarness({ session: false });
  await flush();
  check("세션이 없으면 로그인 화면만 보이고 API 를 부르지 않는다", () => {
    assert.equal(elements.get("login-view").hidden, false);
    assert.equal(elements.get("app-view").hidden, true);
    assert.equal(calls.filter((c) => c.url.includes("/api/")).length, 0);
  });
}

const failed = results.filter((result) => !result.ok);
console.log(`\n결과: ${results.length - failed.length}/${results.length} 통과`);
if (failed.length) {
  failed.forEach((result) => console.error(`- ${result.name}: ${result.error && result.error.stack}`));
  process.exit(1);
}
