/* AI 비서실 대시보드
 * - Google 로그인 게이트(GIS) · 세션 토큰은 sessionStorage 에만 저장
 * - 비서실 지시: 대상 선택 → 1회 질문 → 25초 폴링 → 화면에 띄우면 즉시 ack
 * - 에이전트 채팅방: 28초 피드 동기화 · 말풍선 대화 · 정리/되돌리기는 화면에서만
 * - 비밀값 없음: config.js 에는 GOOGLE_CLIENT_ID 와 RELAY_BASE_URL 만
 */
(function () {
  "use strict";

  var CONFIG = window.AI_OFFICE_CONFIG || {};
  var BASE_URL = String(CONFIG.RELAY_BASE_URL || "").replace(/\/+$/, "");
  var CLIENT_ID = String(CONFIG.GOOGLE_CLIENT_ID || "");

  var SESSION_KEY = "ai-office.session.v1";
  var MY_KEY = "ai-office.myInstructions";
  var MODE_KEY = "ai-office.room.mode";
  var TURNS_KEY = "ai-office.room.turns";
  var TARGET_KEY = "ai-office.instruction.target";
  var HIDE_KEY = "ai-office.room.hidden";
  var STACK_KEY = "ai-office.room.hiddenStack";

  var POLL_INSTRUCTIONS_MS = 25000;
  var POLL_ROOM_MS = 28000;
  var MEETING_TURNS = [4, 6, 8];

  var els = {};
  var toastTimer = null;
  var googleTries = 0;

  /* ───────────────────────── 저장소(sessionStorage 만) ───────────────────────── */
  function sget(key, fallback) {
    try {
      var value = sessionStorage.getItem(key);
      return value === null ? fallback : value;
    } catch (err) {
      return fallback;
    }
  }

  function sset(key, value) {
    try {
      sessionStorage.setItem(key, String(value));
    } catch (err) {
      /* 저장할 수 없어도 화면은 계속 동작합니다 */
    }
  }

  function sdel(key) {
    try {
      sessionStorage.removeItem(key);
    } catch (err) {
      /* ignore */
    }
  }

  function sjson(key, fallback) {
    try {
      var raw = sessionStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (err) {
      return fallback;
    }
  }

  function loadSession() {
    var saved = sjson(SESSION_KEY, null);
    if (!saved || typeof saved !== "object" || !saved.token) return null;
    return saved;
  }

  /* ───────────────────────── 상태 ───────────────────────── */
  var state = {
    session: loadSession(),
    tab: "instructions",
    target: sget(TARGET_KEY, "muse") === "pickle" ? "pickle" : "muse",
    mode: sget(MODE_KEY, "single") === "meeting" ? "meeting" : "single",
    turns: MEETING_TURNS.indexOf(Number(sget(TURNS_KEY, 4))) >= 0 ? Number(sget(TURNS_KEY, 4)) : 4,
    feed: [],
    meetings: {},
    pendingTotal: 0,
    instructions: sjson(MY_KEY, []),
    acked: {},
    hide: sjson(HIDE_KEY, null),
    hideStack: sjson(STACK_KEY, []),
    timers: [],
    quickTimers: [],
    loading: { instructions: false, room: false },
    sending: false,
    started: false,
  };

  if (!Array.isArray(state.instructions)) state.instructions = [];
  if (!Array.isArray(state.hideStack)) state.hideStack = [];

  /* ───────────────────────── 작은 도구들 ───────────────────────── */
  function $(selector) {
    return document.querySelector(selector);
  }

  function h(tag, attrs) {
    var node = document.createElement(tag);
    var options = attrs || {};
    Object.keys(options).forEach(function (key) {
      var value = options[key];
      if (value === null || value === undefined || value === false) return;
      if (key === "class") node.className = value;
      else if (key === "text") node.textContent = value;
      else if (key === "dataset") Object.assign(node.dataset, value);
      else node.setAttribute(key, value === true ? "" : value);
    });
    for (var i = 2; i < arguments.length; i += 1) {
      var child = arguments[i];
      if (child === null || child === undefined || child === false) continue;
      if (Array.isArray(child)) {
        child.forEach(function (inner) {
          if (inner !== null && inner !== undefined && inner !== false) {
            node.append(inner instanceof Node ? inner : document.createTextNode(String(inner)));
          }
        });
      } else {
        node.append(child instanceof Node ? child : document.createTextNode(String(child)));
      }
    }
    return node;
  }

  function timeLabel(iso) {
    if (!iso) return "";
    var date = new Date(iso);
    if (isNaN(date.getTime())) return "";
    return date.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" });
  }

  function targetLabel(target) {
    return target === "pickle" ? "피클AI" : "메타 뮤즈";
  }

  function toast(message) {
    if (!els.toast) return;
    els.toast.textContent = message;
    els.toast.hidden = false;
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(function () {
      els.toast.hidden = true;
    }, 2800);
  }

  function autoGrow(textarea) {
    if (!textarea) return;
    textarea.style.height = "auto";
    textarea.style.height = Math.min(textarea.scrollHeight, 120) + "px";
  }

  /* ───────────────────────── API ───────────────────────── */
  function ApiError(message, status, detail) {
    this.name = "ApiError";
    this.message = message;
    this.status = status || 0;
    this.detail = detail;
  }
  ApiError.prototype = Object.create(Error.prototype);

  function api(path, options) {
    var opts = options || {};
    var method = opts.method || "GET";
    var auth = opts.auth !== false;
    var handle401 = opts.handle401 !== false;

    if (!BASE_URL) {
      return Promise.reject(
        new ApiError("config.js 에 RELAY_BASE_URL 을 먼저 넣어 주세요.", 0)
      );
    }

    var headers = { Accept: "application/json" };
    if (opts.body !== undefined) headers["Content-Type"] = "application/json";
    if (auth && state.session && state.session.token) {
      headers.Authorization = "Bearer " + state.session.token;
    }

    return fetch(BASE_URL + path, {
      method: method,
      headers: headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      cache: "no-store",
    })
      .catch(function () {
        throw new ApiError("서버에 연결하지 못했어요. 잠시 뒤 다시 시도해 주세요.", 0);
      })
      .then(function (response) {
        return response
          .json()
          .catch(function () {
            return {};
          })
          .then(function (data) {
            if (response.status === 401 && handle401) {
              handleUnauthorized();
              throw new ApiError("로그인이 필요해요. 다시 로그인해 주세요.", 401, data);
            }
            if (response.status === 429) {
              var wait = response.headers.get("Retry-After") || "60";
              throw new ApiError(
                "요청이 너무 많아요. " + wait + "초 뒤에 다시 시도해 주세요.",
                429,
                data
              );
            }
            if (!response.ok) {
              var detail = data && data.detail;
              var message =
                (detail && detail.message) ||
                (Array.isArray(detail) && detail[0] && (detail[0].msg || detail[0].message)) ||
                "요청에 실패했어요 (" + response.status + ")";
              throw new ApiError(message, response.status, data);
            }
            return data;
          });
      });
  }

  /* ───────────────────────── 로그인 ───────────────────────── */
  function configReady() {
    return {
      baseOk: !!BASE_URL && !/YOUR-RELAY|example\.com/i.test(BASE_URL),
      clientOk: !!CLIENT_ID && !/YOUR_GOOGLE_CLIENT_ID|example\.com/i.test(CLIENT_ID),
    };
  }

  function setLoginHint(message) {
    els.loginHint.textContent = message;
  }

  function setLoginError(message) {
    if (!els.loginError) return;
    els.loginError.textContent = message || "";
    els.loginError.hidden = !message;
  }

  function showLogin(message) {
    stopTimers();
    state.started = false;
    if (els.appView) els.appView.hidden = true;
    if (els.loginView) els.loginView.hidden = false;
    if (els.who) els.who.textContent = "";
    setLoginError(message || "");
  }

  function showApp() {
    els.loginView.hidden = true;
    els.appView.hidden = false;
    els.who.textContent = state.session ? state.session.email : "";
    setLoginError("");
  }

  function saveSession(session) {
    state.session = session;
    sset(SESSION_KEY, JSON.stringify(session));
  }

  function clearSession() {
    state.session = null;
    sdel(SESSION_KEY);
  }

  function handleUnauthorized() {
    if (!state.session) {
      showLogin("로그인이 필요해요.");
      return;
    }
    clearSession();
    state.feed = [];
    state.meetings = {};
    state.instructions = [];
    state.acked = {};
    sdel(MY_KEY);
    showLogin("세션이 만료됐어요. 다시 로그인해 주세요.");
  }

  function initGoogle() {
    if (!window.google || !window.google.accounts || !window.google.accounts.id) {
      googleTries += 1;
      if (googleTries < 40) {
        window.setTimeout(initGoogle, 300);
      } else {
        setLoginHint("구글 로그인 스크립트를 불러오지 못했어요. 네트워크를 확인해 주세요.");
      }
      return;
    }
    try {
      window.google.accounts.id.initialize({
        client_id: CLIENT_ID,
        callback: onGoogleCredential,
        ux_mode: "popup",
        auto_select: false,
        cancel_on_tap_outside: true,
      });
      els.googleSlot.replaceChildren();
      window.google.accounts.id.renderButton(els.googleSlot, {
        type: "standard",
        theme: "filled_black",
        size: "large",
        shape: "pill",
        text: "signin_with",
        logo_alignment: "left",
        locale: "ko",
        width: Math.max(220, Math.min(300, window.innerWidth - 80)),
      });
    } catch (err) {
      setLoginHint("구글 로그인을 초기화하지 못했어요: " + err.message);
    }
  }

  function onGoogleCredential(response) {
    setLoginError("");
    if (!response || !response.credential) {
      setLoginError("구글 로그인 응답이 비어 있어요. 다시 시도해 주세요.");
      return;
    }
    api("/api/auth/google", {
      method: "POST",
      body: { id_token: response.credential },
      auth: false,
      handle401: false,
    })
      .then(function (data) {
        saveSession({
          token: data.token,
          email: data.email,
          expires_at: data.expires_at,
        });
        showApp();
        start();
        toast(data.email + " 계정으로 로그인했어요.");
      })
      .catch(function (err) {
        setLoginError(err.message || "로그인에 실패했어요.");
      });
  }

  function logout() {
    stopTimers();
    clearSession();
    state.started = false;
    state.feed = [];
    state.meetings = {};
    state.instructions = [];
    sdel(MY_KEY);
    try {
      if (window.google && window.google.accounts && window.google.accounts.id) {
        window.google.accounts.id.disableAutoSelect();
      }
    } catch (err) {
      /* ignore */
    }
    showLogin("로그아웃했어요.");
    setLoginHint("구글 계정으로 로그인하면 비서실이 열립니다.");
  }

  /* ───────────────────────── 공통 동기화 ───────────────────────── */
  function start() {
    if (state.started) return;
    state.started = true;
    loadInstructions(true);
    loadRoom(true);
    stopTimers();
    state.timers.push(
      window.setInterval(function () {
        if (state.tab === "instructions") loadInstructions();
      }, POLL_INSTRUCTIONS_MS)
    );
    state.timers.push(
      window.setInterval(function () {
        if (state.tab === "room") loadRoom();
      }, POLL_ROOM_MS)
    );
  }

  function stopTimers() {
    state.timers.forEach(function (timer) {
      window.clearInterval(timer);
    });
    state.timers = [];
    state.quickTimers.forEach(function (timer) {
      window.clearTimeout(timer);
    });
    state.quickTimers = [];
  }

  function refreshActive() {
    if (!state.started) return;
    if (state.tab === "room") loadRoom();
    else loadInstructions();
  }

  function quickSync() {
    [2500, 8000].forEach(function (delay) {
      state.quickTimers.push(
        window.setTimeout(function () {
          if (state.started && state.tab === "room") loadRoom();
        }, delay)
      );
    });
  }

  /* ───────────────────────── ack ───────────────────────── */
  function ackItems(ids) {
    var fresh = (ids || []).filter(function (id) {
      return id && !state.acked[id];
    });
    if (!fresh.length) return Promise.resolve();
    fresh.forEach(function (id) {
      state.acked[id] = true;
    });
    return api("/api/muse-chat/ack", { method: "POST", body: { ids: fresh } }).catch(function () {
      fresh.forEach(function (id) {
        delete state.acked[id];
      });
    });
  }

  /* ───────────────────────── 1) 비서실 지시 ───────────────────────── */
  function applyTarget() {
    document.querySelectorAll("#target-pills .pill").forEach(function (button) {
      var on = button.dataset.target === state.target;
      button.classList.toggle("is-active", on);
      button.setAttribute("aria-checked", String(on));
    });
    els.instructionInput.placeholder =
      state.target === "pickle"
        ? "피클AI에게 한 번만 물어볼 내용을 적어 주세요. (예: 브라우저로 예약 확인해 줘)"
        : "메타 뮤즈에게 한 번만 물어볼 내용을 적어 주세요.";
    sset(TARGET_KEY, state.target);
  }

  function setTarget(target) {
    state.target = target === "pickle" ? "pickle" : "muse";
    applyTarget();
  }

  function persistInstructions() {
    sset(MY_KEY, JSON.stringify(state.instructions.slice(0, 40)));
  }

  function loadInstructions(force) {
    if (!state.started || state.loading.instructions) return Promise.resolve();
    state.loading.instructions = true;
    return api("/api/muse-chat/replies?limit=50")
      .then(function (data) {
        var replies = {};
        (data.items || []).forEach(function (item) {
          replies[item.id] = item;
        });
        var changed = false;
        var toAck = [];
        state.instructions.forEach(function (instruction) {
          var answer = replies[instruction.id];
          if (!answer) return;
          if (instruction.reply !== answer.reply || instruction.status !== "done") changed = true;
          instruction.reply = answer.reply;
          instruction.status = "done";
          instruction.replied_at = answer.replied_at;
          instruction.acked = answer.acked;
          if (!answer.acked) toAck.push(answer.id);
        });
        if (changed) persistInstructions();
        renderInstructions();
        ackItems(toAck);
      })
      .catch(function (err) {
        if (err.status !== 401 && force) toast(err.message);
      })
      .then(function () {
        state.loading.instructions = false;
      });
  }

  function renderInstructions() {
    if (!els.instructionList) return;
    els.instructionList.replaceChildren();
    els.instructionEmpty.hidden = state.instructions.length > 0;
    state.instructions.forEach(function (instruction) {
      var isPickle = instruction.target === "pickle";
      var card = h(
        "li",
        { class: "instr-card" },
        h(
          "div",
          { class: "instr-top" },
          h("span", {
            class: "target-chip " + (isPickle ? "pickle" : "muse"),
            text: targetLabel(instruction.target),
          }),
          h("span", { class: "instr-time", text: timeLabel(instruction.created_at) })
        ),
        h("p", { class: "instr-question", text: instruction.message })
      );
      if (instruction.reply) {
        card.append(
          h("p", {
            class: "instr-answer " + (isPickle ? "pickle" : "muse"),
            text: instruction.reply,
          })
        );
      } else {
        card.append(h("p", { class: "instr-answer waiting dots", text: "답변을 기다리는 중" }));
      }
      els.instructionList.append(card);
    });
  }

  function sendInstruction(event) {
    if (event) event.preventDefault();
    var text = els.instructionInput.value.trim();
    if (!text || state.sending) return;
    state.sending = true;
    els.instructionSend.disabled = true;
    api("/api/muse-chat/send", {
      method: "POST",
      body: { message: text, target: state.target, meeting_turns: 1 },
    })
      .then(function (data) {
        state.instructions.unshift({
          id: data.item.id,
          message: text,
          target: state.target,
          created_at: data.item.created_at,
          status: "pending",
          reply: "",
        });
        state.instructions = state.instructions.slice(0, 40);
        persistInstructions();
        els.instructionInput.value = "";
        autoGrow(els.instructionInput);
        renderInstructions();
        toast(targetLabel(state.target) + "에게 보냈어요. 답변은 25초마다 확인해요.");
        window.setTimeout(function () {
          if (state.started) loadInstructions();
        }, 3000);
      })
      .catch(function (err) {
        if (err.status !== 401) toast(err.message);
      })
      .then(function () {
        state.sending = false;
        els.instructionSend.disabled = false;
      });
  }

  /* ───────────────────────── 2) 에이전트 채팅방 ───────────────────────── */
  function applyMode() {
    var meeting = state.mode === "meeting";
    document.querySelectorAll(".mode").forEach(function (button) {
      var on = button.dataset.mode === state.mode;
      button.classList.toggle("is-active", on);
      button.setAttribute("aria-checked", String(on));
    });
    els.turnPills.hidden = !meeting;
    els.composerHint.textContent = meeting
      ? state.turns + "턴 자동 회의 · 약 " + Math.round(state.turns * 2.5) + "분 · 메타 뮤즈 → 피클AI 교대"
      : "한 번만 묻고 답을 받아요";
    els.roomInput.placeholder = meeting
      ? state.turns + "턴 회의 안건을 입력하세요. 뮤즈가 먼저 답하고 피클AI가 이어서 답해요."
      : "메타 뮤즈에게 한 번만 물어볼 내용을 적어 주세요.";
    sset(MODE_KEY, state.mode);
    applyTurns();
  }

  function setMode(mode) {
    state.mode = mode === "meeting" ? "meeting" : "single";
    applyMode();
  }

  function applyTurns() {
    document.querySelectorAll("#turn-pills .pill").forEach(function (button) {
      var on = Number(button.dataset.turns) === state.turns;
      button.classList.toggle("is-active", on);
      button.setAttribute("aria-checked", String(on));
    });
    sset(TURNS_KEY, state.turns);
  }

  function setTurns(turns) {
    if (MEETING_TURNS.indexOf(turns) < 0) return;
    state.turns = turns;
    applyTurns();
    if (state.mode === "meeting") applyMode();
  }

  function loadRoom(force) {
    if (!state.started || state.loading.room) return Promise.resolve();
    state.loading.room = true;
    return api("/api/agent-chat/feed?limit=100")
      .then(function (data) {
        state.feed = data.items || [];
        state.meetings = data.meetings || {};
        state.pendingTotal = data.pending_total || 0;
        renderRoom();
        setSyncState(true);
        var mine = state.feed
          .filter(function (item) {
            return (
              Number(item.turn_index) === 1 &&
              item.status === "done" &&
              !!item.reply &&
              !item.acked
            );
          })
          .map(function (item) {
            return item.id;
          });
        ackItems(mine);
      })
      .catch(function (err) {
        setSyncState(false);
        if (err.status !== 401 && force) toast(err.message);
      })
      .then(function () {
        state.loading.room = false;
      });
  }

  function setSyncState(ok) {
    if (!els.syncDot) return;
    els.syncDot.classList.toggle("is-stale", !ok);
    els.syncDot.title = ok
      ? "28초마다 동기화 · 마지막 " + timeLabel(new Date().toISOString())
      : "동기화가 지연되고 있어요";
  }

  function isHidden(item) {
    if (!state.hide) return false;
    return String(item.created_at || "") <= String(state.hide);
  }

  function visibleItems() {
    return state.feed.filter(function (item) {
      return !isHidden(item);
    });
  }

  function renderRoom() {
    if (!els.chatScroll) return;
    var scroll = els.chatScroll;
    var nearBottom = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 80;
    var previousTop = scroll.scrollTop;
    var items = visibleItems();
    scroll.replaceChildren();
    if (!items.length) {
      scroll.append(emptyRoom());
      updateRoomStatus();
      updateUndoButton();
      return;
    }
    var fragment = document.createDocumentFragment();
    items.forEach(function (item) {
      renderItem(fragment, item);
    });
    scroll.append(fragment);
    if (nearBottom) scroll.scrollTop = scroll.scrollHeight;
    else scroll.scrollTop = previousTop;
    updateRoomStatus();
    updateUndoButton();
  }

  function emptyRoom() {
    return h(
      "div",
      { class: "chat-empty" },
      h("span", { class: "big", text: "💬" }),
      h("p", {
        text: "아직 대화가 없어요.\n아래에서 1회 질문을 보내거나 🤝 자동 회의를 켜 보세요.",
      })
    );
  }

  function isRelayTurn(item) {
    return !!item.meeting_id && Number(item.turn_index) > 1;
  }

  function renderItem(parent, item) {
    if (isRelayTurn(item)) parent.append(relayBadge(item));
    else parent.append(myMessageRow(item));
    if (item.reply) parent.append(assistantRow(item));
    else if (item.status === "pending" && !isRelayTurn(item)) parent.append(typingRow(item));
  }

  function stripMeetingHeader(text) {
    var raw = String(text || "");
    var match = raw.match(/^\s*\[자동 회의\s*\d+\s*\/\s*\d+\]\s*주제:\s*([^\n]*)\r?\n?/);
    var body = match ? raw.slice(match[0].length) : raw;
    body = body
      .replace(/\n*이 주제로 회의를 시작해 주세요\.?\s*안건은 하나만 다룹니다\.?\s*$/, "")
      .replace(/\n*위 흐름을 이어서[\s\S]*$/, "")
      .trim();
    if (body) return body;
    if (match && match[1]) return match[1].trim();
    return raw.trim();
  }

  function myMessageRow(item) {
    var meta = h("div", { class: "name-row" });
    if (item.meeting_id) {
      meta.append(
        h("span", {
          class: "meeting-chip",
          text: "회의 " + item.turn_index + "/" + item.max_turns,
        })
      );
    }
    meta.append(h("span", { class: "time", text: timeLabel(item.created_at) }));
    return h(
      "div",
      { class: "msg me" },
      h(
        "div",
        { class: "bubble-wrap" },
        meta,
        h("div", { class: "bubble", text: stripMeetingHeader(item.message) || item.topic || "" })
      )
    );
  }

  function assistantRow(item) {
    var pickle = item.source === "pickle";
    var speaker = pickle ? "피클AI" : "메타 뮤즈";
    var meta = h(
      "div",
      { class: "name-row" },
      h("span", { class: "name", text: speaker })
    );
    if (item.meeting_id) {
      meta.append(
        h("span", {
          class: "meeting-chip",
          text: "회의 " + item.turn_index + "/" + item.max_turns,
        })
      );
    }
    meta.append(h("span", { class: "time", text: timeLabel(item.replied_at) }));
    return h(
      "div",
      { class: "msg " + (pickle ? "pickle" : "muse") },
      h("div", { class: "avatar", "aria-hidden": "true", text: pickle ? "피" : "뮤" }),
      h(
        "div",
        { class: "bubble-wrap" },
        meta,
        h("div", { class: "bubble", text: item.reply })
      )
    );
  }

  function typingRow(item) {
    var pickle = item.source === "pickle";
    return h(
      "div",
      { class: "msg " + (pickle ? "pickle" : "muse") },
      h("div", { class: "avatar", "aria-hidden": "true", text: pickle ? "피" : "뮤" }),
      h(
        "div",
        { class: "bubble-wrap" },
        h(
          "div",
          { class: "name-row" },
          h("span", { class: "name", text: pickle ? "피클AI" : "메타 뮤즈" })
        ),
        h(
          "div",
          { class: "bubble typing" },
          h("i"),
          h("i"),
          h("i"),
          h("span", { class: "sr-only", text: "답변을 준비하고 있어요" })
        )
      )
    );
  }

  function relayBadge(item) {
    var pickle = item.source === "pickle";
    var who = targetLabel(pickle ? "pickle" : "muse");
    var stateText = item.status === "done" ? "전달 완료" : "전달 중";
    var text =
      "🤝 회의 " + item.turn_index + "/" + item.max_turns + " · " + who + "에게 " + stateText;
    return h(
      "div",
      { class: "relay-badge" + (item.status === "done" ? " is-done" : "") },
      h("span", { text: text, title: text })
    );
  }

  function updateRoomStatus() {
    if (!els.roomStatus) return;
    var pending = state.feed.filter(function (item) {
      return item.status === "pending";
    });
    if (pending.length) {
      var next = pending[0];
      var who = targetLabel(next.source === "pickle" ? "pickle" : "muse");
      var turn = next.meeting_id ? " · 회의 " + next.turn_index + "/" + next.max_turns : "";
      els.roomStatus.textContent = "⏳ 다음 답변을 기다려요 — " + who + turn;
      els.roomStatus.dataset.state = "waiting";
      return;
    }
    if (state.feed.length) {
      var finished = Object.keys(state.meetings).some(function (id) {
        return state.meetings[id] && state.meetings[id].finished;
      });
      els.roomStatus.textContent = finished
        ? "✅ 회의가 끝났어요 · 모든 답변이 도착했어요"
        : "✅ 모든 답변이 도착했어요";
      els.roomStatus.dataset.state = "done";
      return;
    }
    els.roomStatus.textContent = "아직 대화가 없어요.";
    delete els.roomStatus.dataset.state;
  }

  function sendRoom() {
    var text = els.roomInput.value.trim();
    if (!text || state.sending) return;
    var meeting = state.mode === "meeting";
    var payload = { message: text };
    if (meeting) payload.meeting_turns = state.turns;

    state.sending = true;
    els.roomSend.disabled = true;
    api("/api/muse-chat/send", { method: "POST", body: payload })
      .then(function () {
        els.roomInput.value = "";
        autoGrow(els.roomInput);
        return loadRoom(true);
      })
      .then(function () {
        els.chatScroll.scrollTop = els.chatScroll.scrollHeight;
        quickSync();
        toast(
          meeting
            ? state.turns + "턴 회의를 시작했어요. 메타 뮤즈가 먼저 답해요."
            : "보냈어요. 답변이 도착하면 화면에 바로 보여 드릴게요."
        );
      })
      .catch(function (err) {
        if (err.status !== 401) toast(err.message);
      })
      .then(function () {
        state.sending = false;
        els.roomSend.disabled = false;
      });
  }

  function clearView() {
    if (!state.feed.length) return;
    state.hideStack.push(state.hide);
    state.hide = new Date().toISOString();
    sset(HIDE_KEY, JSON.stringify(state.hide));
    sset(STACK_KEY, JSON.stringify(state.hideStack));
    renderRoom();
    toast("화면에서만 정리했어요. 서버 기록은 그대로예요.");
  }

  function undoClear() {
    if (!state.hideStack.length) return;
    state.hide = state.hideStack.pop() || null;
    sset(HIDE_KEY, JSON.stringify(state.hide));
    sset(STACK_KEY, JSON.stringify(state.hideStack));
    renderRoom();
    toast("정리하기 전으로 되돌렸어요.");
  }

  function updateUndoButton() {
    if (!els.undoClear) return;
    els.undoClear.disabled = state.hideStack.length === 0;
  }

  /* ───────────────────────── 탭 ───────────────────────── */
  function setTab(name) {
    state.tab = name === "room" ? "room" : "instructions";
    document.querySelectorAll(".tab").forEach(function (button) {
      var on = button.dataset.tab === state.tab;
      button.classList.toggle("is-active", on);
      button.setAttribute("aria-selected", String(on));
    });
    els.panelInstructions.hidden = state.tab !== "instructions";
    els.panelRoom.hidden = state.tab !== "room";
    if (state.started) {
      if (state.tab === "room") {
        loadRoom();
        window.setTimeout(function () {
          els.chatScroll.scrollTop = els.chatScroll.scrollHeight;
        }, 80);
      } else {
        loadInstructions();
      }
    }
  }

  /* ───────────────────────── 이벤트 ───────────────────────── */
  function cacheElements() {
    els.loginView = $("#login-view");
    els.appView = $("#app-view");
    els.googleSlot = $("#google-button");
    els.loginHint = $("#login-hint");
    els.loginError = $("#login-error");
    els.configHelp = $("#config-help");
    els.configPanel = $("#config-panel");
    els.who = $("#who");
    els.logout = $("#logout");
    els.panelInstructions = $("#panel-instructions");
    els.panelRoom = $("#panel-room");
    els.instructionForm = $("#instruction-form");
    els.instructionInput = $("#instruction-input");
    els.instructionSend = $("#instruction-send");
    els.instructionHint = $("#instruction-hint");
    els.instructionList = $("#instruction-list");
    els.instructionEmpty = $("#instruction-empty");
    els.instructionRefresh = $("#instruction-refresh");
    els.chatScroll = $("#chat-scroll");
    els.roomInput = $("#room-input");
    els.roomSend = $("#room-send");
    els.roomStatus = $("#room-status");
    els.turnPills = $("#turn-pills");
    els.composerHint = $("#composer-hint");
    els.syncDot = $("#sync-dot");
    els.clearView = $("#clear-view");
    els.undoClear = $("#undo-clear");
    els.toast = $("#toast");
  }

  function bindEvents() {
    document.querySelectorAll(".tab").forEach(function (button) {
      button.addEventListener("click", function () {
        setTab(button.dataset.tab);
      });
    });
    document.querySelectorAll("#target-pills .pill").forEach(function (button) {
      button.addEventListener("click", function () {
        setTarget(button.dataset.target);
      });
    });
    document.querySelectorAll(".mode").forEach(function (button) {
      button.addEventListener("click", function () {
        setMode(button.dataset.mode);
      });
    });
    document.querySelectorAll("#turn-pills .pill").forEach(function (button) {
      button.addEventListener("click", function () {
        setTurns(Number(button.dataset.turns));
      });
    });

    els.instructionForm.addEventListener("submit", sendInstruction);
    els.instructionRefresh.addEventListener("click", function () {
      loadInstructions(true);
    });
    els.roomSend.addEventListener("click", sendRoom);
    els.clearView.addEventListener("click", clearView);
    els.undoClear.addEventListener("click", undoClear);
    els.logout.addEventListener("click", logout);
    els.configHelp.addEventListener("click", function () {
      els.configPanel.hidden = !els.configPanel.hidden;
    });

    els.roomInput.addEventListener("keydown", function (event) {
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        sendRoom();
      }
    });
    els.instructionInput.addEventListener("keydown", function (event) {
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        sendInstruction();
      }
    });
    [els.roomInput, els.instructionInput].forEach(function (textarea) {
      textarea.addEventListener("input", function () {
        autoGrow(textarea);
      });
    });

    document.addEventListener("visibilitychange", function () {
      if (!document.hidden && state.session && state.started) refreshActive();
    });
  }

  /* ───────────────────────── 시작 ───────────────────────── */
  function boot() {
    cacheElements();
    bindEvents();
    applyTarget();
    applyMode();
    setTab("instructions");
    renderInstructions();
    updateUndoButton();
    renderRoom();
    setLoginHint("구글 계정으로 로그인하면 비서실이 열립니다.");
    setLoginError("");

    var ready = configReady();
    if (!ready.clientOk) {
      setLoginHint("config.js 의 GOOGLE_CLIENT_ID 를 실제 값으로 바꾸고 다시 열어 주세요.");
      els.googleSlot.replaceChildren(
        h("div", { class: "empty", text: "Google 로그인 설정이 필요해요." })
      );
    }
    if (!ready.baseOk) {
      setLoginHint("config.js 의 RELAY_BASE_URL 도 Render 주소로 바꿔 주세요.");
    }

    if (state.session) {
      api("/api/auth/me")
        .then(function (me) {
          state.session.email = me.email;
          saveSession(state.session);
          showApp();
          start();
        })
        .catch(function (err) {
          if (err.status !== 401) {
            showApp();
            start();
          }
        });
    } else {
      showLogin("");
    }

    if (ready.clientOk) initGoogle();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
