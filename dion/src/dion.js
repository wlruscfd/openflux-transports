var DION_DEFAULTS = {
  gateway: "https://api.dion.vc",
  socket: "wss://sockets-pool.dion.vc/wss",
  chats: "https://chats-api.dion.vc",
  envs: "https://dion.vc/platform/envs.json",
  product: "6.30.3",
  origin: "https://dion.vc",
  ua: "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Mobile Safari/537.36",
};

var DION_READ_TIMEOUT_MS = 90000;
var DION_MIN_INTERVAL_MS = 30;
var DION_OFFER_GRACE_MS = 8000;
var lastSendAt = 0;
var pingTimer = null;
var guestName, slug, session, reconnectTimer;
var running = false, isExit = false, reconnectAttempt = 0;
var preferAll = false;
var guests = 1, lane = 1;

function randBytes(n) { return new Uint8Array(crypto.randomBytes(n)); }
function utf8(s) { return text.encode(s); }
function fromUtf8(b) { return text.decode(b); }
function b64Of(b) { return base64.encode(b); }
function unb64(s) { return base64.decode(s); }
function sealField(key, plain) { return b64Of(key.seal(utf8(plain))); }
function openField(key, field) { return fromUtf8(key.open(unb64(field))); }

function hexOf(b) {
  var s = "";
  for (var i = 0; i < b.length; i++) s += (b[i] < 16 ? "0" : "") + b[i].toString(16);
  return s;
}

function b64url(b) {
  return b64Of(b).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function unb64url(s) {
  var t = s.replace(/-/g, "+").replace(/_/g, "/");
  while (t.length % 4) t += "=";
  return unb64(t);
}

function sleep(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); }

function pingPresence() {
  var s = session;
  if (!s || !s.conference) return;
  try {
    s.conference.send(JSON.stringify({ jsonrpc: "2.0", method: "client:request:im_here_confirm", params: {} }));
  } catch (e) {}
}

async function until(pred, timeoutMs, what) {
  var deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (pred()) return true;
    await sleep(50);
  }
  throw new Error("dion: timeout waiting for " + what);
}

function uuid() {
  var b = randBytes(16);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  var h = hexOf(b);
  return h.substr(0, 8) + "-" + h.substr(8, 4) + "-" + h.substr(12, 4) + "-" + h.substr(16, 4) + "-" + h.substr(20);
}

async function httpJson(method, target, headers, body) {
  var opts = { method: method, headers: headers || {} };
  opts.headers["User-Agent"] = DION_DEFAULTS.ua;
  opts.headers["Accept-Language"] = "ru";
  if (body !== undefined && body !== null) opts.body = JSON.stringify(body);
  var res = await http.fetch({
    url: target,
    method: opts.method,
    headers: opts.headers,
    body: opts.body,
  });
  return { status: res.status, text: res.body };
}

function jsonOf(r) {
  try { return JSON.parse(r.text); } catch (e) { return null; }
}

function extractSlug(raw) {
  var m = /\/event\/([A-Za-z0-9_-]+)/.exec(raw || "");
  if (m) return m[1];
  var q = /(?:^|[?&])slug=([A-Za-z0-9_-]+)/.exec(raw || "");
  if (q) return q[1];
  if (/^[A-Za-z0-9_-]+$/.test(raw || "")) return raw;
  return "";
}

async function loadHosts() {
  var h = {
    gateway: DION_DEFAULTS.gateway,
    socket: DION_DEFAULTS.socket,
    chats: DION_DEFAULTS.chats,
  };
  try {
    var r = await httpJson("GET", DION_DEFAULTS.envs, {});
    var env = jsonOf(r);
    if (env) {
      if (env.DION_PLATFORM_GATEWAY_API_HOST) h.gateway = String(env.DION_PLATFORM_GATEWAY_API_HOST).replace(/\/+$/, "");
      if (env.DION_PLATFORM_SOCKET_API_HOST) h.socket = String(env.DION_PLATFORM_SOCKET_API_HOST);
      if (env.DION_PLATFORM_CRYPTO_API_HOST) h.chats = String(env.DION_PLATFORM_CRYPTO_API_HOST).replace(/\/+$/, "");
    }
  } catch (e) {}
  return h;
}

async function resolveEvent(hosts) {
  var r = await httpJson("GET", hosts.gateway + "/conference/v2/events/slug/" + encodeURIComponent(slug), { Accept: "application/json" });
  if (r.status === 404) throw new Error("dion: event not found");
  if (r.status !== 200) throw new Error("dion: event lookup " + r.status);
  var ev = jsonOf(r);
  if (!ev || !ev.id) throw new Error("dion: event has no id");
  if (ev.status && ev.status !== "active") throw new Error("dion: event status " + ev.status);
  return ev;
}

async function registerGuest(hosts, eventId) {
  var r = await httpJson("POST", hosts.gateway + "/platform/v2/users/register/guest",
    { "Content-Type": "application/json", Accept: "application/json" },
    { name: guestName, event_id: eventId });
  if (r.status !== 200 && r.status !== 201) throw new Error("dion: guest register " + r.status);
}

async function whoami(hosts) {
  var r = await httpJson("GET", hosts.gateway + "/platform/v1/whoami", { Accept: "application/json" });
  var who = jsonOf(r);
  if (!who) return "";
  return (who.profile && who.profile.id) || who.id || "";
}

async function newCryptoSession(hosts) {
  var pair = crypto.newP256();
  var r = await httpJson("POST", hosts.chats + "/v1/crypto/sessions",
    { "Content-Type": "application/json", "Dc-Encode-Codec-Type": "b64" },
    { client_public_key: b64Of(pair.publicKey), format: 2 });
  if (r.status === 401) throw new Error("dion: crypto session unauthorized");
  if (r.status !== 200 && r.status !== 201) throw new Error("dion: crypto session " + r.status);
  var hs = jsonOf(r);
  if (!hs || !hs.session_id || !hs.server_public_key) throw new Error("dion: incomplete crypto handshake");
  var key = pair.deriveAESGCM(unb64(hs.server_public_key));
  return { sessionId: hs.session_id, key: key };
}

function wsHeaders() {
  return { "User-Agent": DION_DEFAULTS.ua, Origin: DION_DEFAULTS.origin, "Accept-Language": "ru" };
}

async function joinConference(s) {
  var ticketRes = await httpJson("POST", s.hosts.gateway + "/conference/v2/connect/wss",
    { "Content-Type": "application/json", Accept: "application/json" },
    { session_id: s.sessionId });
  if (ticketRes.status === 401) throw new Error("dion: conference unauthorized");
  if (ticketRes.status !== 200) throw new Error("dion: connect/wss " + ticketRes.status);
  var ticket = jsonOf(ticketRes);
  if (!ticket || !ticket.ticket) throw new Error("dion: connect/wss without ticket");
  var sessionId = ticket.session_id || s.sessionId;
  var url = s.hosts.socket + "?ticket=" + encodeURIComponent(ticket.ticket) +
    "&session_id=" + encodeURIComponent(sessionId) + "&socket_version=2.0";
  var socket = await ws.open(url, wsHeaders(), { readTimeoutMs: DION_READ_TIMEOUT_MS });
  s.conference = socket;
  checkActive(s);
  s.confState = { connected: false, joined: false, subscribed: false, conversationId: "", ice: [] };
  socket.onmessage = function (frame) {
    if (typeof frame !== "string") return;
    var m;
    try { m = JSON.parse(frame); } catch (e) { return; }
    var method = m.method || "";
    if (method === "server:notify:main:connected") s.confState.connected = true;
    if (method === "server:you_joined") {
      s.confState.joined = true;
      var servers = (m.params && m.params.ice_servers) || [];
      s.confState.ice = servers.map(function (x) {
        return { urls: x.urls, username: x.username || "", credential: x.credential || "" };
      });
    }
    if (method === "server:main:response:subscribe:conference") s.confState.subscribed = true;
    if (method === "server:chat:you_added_to_chat") s.confState.conversationId = (m.params && m.params.conversation_id) || "";
    if (method === "server:response:join_error" || method === "server:you_kicked") s.confState.error = method;
  };
  socket.onclose = function () { drop(s, "socket closed"); };
  await until(function () { checkActive(s); return s.confState.connected; }, 15000, "socket connected");
  socket.send(JSON.stringify({
    jsonrpc: "2.0", method: "client:main:request:subscribe:conference",
    params: {
      event_id: s.eventId, conf_user_session_id: sessionId, main_user_session_id: null,
      product_version: DION_DEFAULTS.product, subscription_version: "2.0", is_ignore_screensharing: false,
    },
  }));
  await until(function () { checkActive(s); return s.confState.joined || s.confState.error; }, 15000, "you_joined");
  if (s.confState.error) throw new Error("dion: join error " + s.confState.error);
  await until(function () { checkActive(s); return s.confState.subscribed; }, 15000, "subscribe response");
  socket.send(JSON.stringify({ jsonrpc: "2.0", method: "client:request:chat:add_me_to_chat", params: {} }));
  await until(function () { checkActive(s); return s.confState.conversationId !== ""; }, 15000, "chat conversation");

}

async function openChats(s) {
  var r = await httpJson("GET", s.hosts.chats + "/v2/connect/wss",
    { "Dc-Crypto-Session-Id": s.crypto.sessionId, Accept: "application/json" });
  if (r.status === 401) throw new Error("dion: chats unauthorized");
  if (r.status !== 200) throw new Error("dion: chats connect " + r.status);
  var cw = jsonOf(r);
  if (!cw) cw = JSON.parse(openField(s.crypto.key, r.text));
  if (!cw.url) throw new Error("dion: chats socket url is empty");
  var socket = await ws.open(cw.url, wsHeaders(), { readTimeoutMs: DION_READ_TIMEOUT_MS });
  s.chats = socket;
  checkActive(s);
  socket.onmessage = function (frame) {
    if (typeof frame !== "string") return;
    var m;
    try { m = JSON.parse(frame); } catch (e) { return; }
    if (m.method === "server:notify:chats:message_new") handleChatMessage(s, m.params || {});
  };
  socket.onclose = function () { drop(s, "socket closed"); };

}

function handleChatMessage(s, params) {
  var message = params.message || {};
  var creator = message.creator || {};
  if (creator.user_id && creator.user_id === s.userId) return;
  var content = message.formatted_content || {};
  var elements = content.elements || [];
  for (var i = 0; i < elements.length; i++) {
    var field = elements[i] && elements[i].text;
    if (!field) continue;
    var plain;
    try { plain = openField(s.crypto.key, field); } catch (e) { continue; }
    if (plain.slice(0, 5) !== "OFD2:" || !active(s)) continue;
    var sig;
    try { sig = JSON.parse(fromUtf8(unb64url(plain.slice(5)))); } catch (e) { continue; }
    enqueueSignal(s, sig);
  }
}

async function postMessages(s, msgs) {
  var now = Date.now();
  if (now - lastSendAt < DION_MIN_INTERVAL_MS) await sleep(DION_MIN_INTERVAL_MS - (now - lastSendAt));
  lastSendAt = Date.now();
  var r = await httpJson("POST", s.hosts.chats + "/v1/messages/batch", {
    "Content-Type": "application/json",
    "Dc-Crypto-Session-Id": s.crypto.sessionId,
    "Dc-Encode-Codec-Type": "b64",
    "Dc-Encoded-Data-Over-Json": "true",
    "Dc-Encrypted-Paths": "messages.#.formatted_content.elements.#.command,messages.#.formatted_content.elements.#.text,messages.#.formatted_content.elements.#.url",
  }, { conversation_id: s.conversationId, messages: msgs });
  if (r.status === 401) throw new Error("dion: session expired");
  if (r.status !== 200) throw new Error("dion: message batch " + r.status);
}

function textElement(s, plain) {
  return {
    attachments_ids: [],
    formatted_content: {
      elements: [{
        style: { bold: false, italic: false, strike: false, underline: false },
        text: sealField(s.crypto.key, plain),
        type: "text",
      }],
      type: "rich_text",
    },
    intermediate_id: uuid(),
  };
}

function active(s) { return running && session === s; }

function checkActive(s) {
  if (!active(s)) throw new Error("session ended");
}

function hasRelay(ice) {
  for (var i = 0; i < (ice || []).length; i++) {
    var urls = ice[i].urls || [];
    if (typeof urls === "string") urls = [urls];
    for (var j = 0; j < urls.length; j++) {
      if (/^turns?:/i.test(String(urls[j]))) return true;
    }
  }
  return false;
}

function dispose(s) {
  if (!s) return;
  if (s.timer) clearTimeout(s.timer);
  if (s.grace) clearTimeout(s.grace);
  if (s.relayTimer) clearTimeout(s.relayTimer);
  if (s.ping) clearInterval(s.ping);
  if (s.retry) clearInterval(s.retry);
  s.signals = [];
  [s.pc, s.chats, s.conference].forEach(function (item) {
    try { if (item) item.close(); } catch (e) {}
  });
}

function drop(s, reason) {
  if (!active(s)) return;
  session = null;
  dispose(s);
  setState("reconnecting", reason);
  var delay = Math.min(500 * Math.pow(2, reconnectAttempt++), 10000);
  reconnectTimer = setTimeout(connectOnce, delay);
}

async function announce(s, force) {
  if (!active(s) || (!force && s.open) || !s.local || s.posting) return;
  s.posting = true;
  try {
    await postMessages(s, [textElement(s, s.local)]);
  } finally {
    s.posting = false;
  }
}

async function describe(s, kind) {
  var pc = s.pc;
  if (!pc) throw new Error("dion: no peer");
  var desc = kind === "offer" ? await pc.createOffer() : await pc.createAnswer();
  if (s.pc !== pc) return;
  if (kind === "offer") {
    s.linkOfferSeq = (s.linkOfferSeq || 0) + 1;
    s.offerSeq = (s.exitGen || 0) * 1000000 + s.linkOfferSeq;
    s.offerID = hexOf(randBytes(8));
  }
  s.gathered = false;
  await pc.setLocalDescription(kind, desc);
  if (s.pc !== pc) return;
  var untilTime = Date.now() + 10000;
  while (active(s) && s.pc === pc && !s.gathered && Date.now() < untilTime) await sleep(50);
  if (!active(s) || s.pc !== pc) return;
  var sig = {
    k: kind, t: s.tag, g: s.gen || 0,
    n: kind === "offer" ? (s.offerSeq || 0) : 0,
    r: kind === "answer" ? (s.replySeq || 0) : 0,
    q: kind === "offer" ? (s.offerID || "") : (s.replyID || ""),
    d: pc.localSDP(),
  };
  if (lane > 1) sig.l = lane;
  s.local = "OFD2:" + b64url(utf8(JSON.stringify(sig)));
  if (kind === "offer") s.offerAt = Date.now();
  await announce(s, true);
}

async function flushIce(s) {
  var list = s.pendingIce || [];
  s.pendingIce = [];
  for (var i = 0; i < list.length; i++) {
    if (list[i].t !== s.peer) continue;
    try {
      await s.pc.addIceCandidate({ candidate: list[i].c, sdpMid: list[i].m, sdpMLineIndex: list[i].i });
    } catch (e) {}
  }
}

function enqueueSignal(s, sig) {
  if (!active(s) || !sig) return;
  if (!s.signals) s.signals = [];
  if (s.signals.length >= 16) s.signals.shift();
  s.signals.push(sig);
  if (!s.draining) drainSignals(s);
}

async function drainSignals(s) {
  s.draining = true;
  try {
    while (active(s) && s.signals && s.signals.length) {
      var sig = s.signals.shift();
      if (!s.pc) {
        console.log("[dion] signal dropped: no peer");
        continue;
      }
      try { await handleSignal(s, sig); } catch (e) { console.log("[dion] signal error: " + String(e)); }
    }
  } finally {
    s.draining = false;
  }
}

async function sendControl(s, sig) {
  if (!active(s)) return;
  var plain = "OFD2:" + b64url(utf8(JSON.stringify(sig)));
  await postMessages(s, [textElement(s, plain)]);
  console.log("[dion] control sent " + sig.k);
}

async function handleSignal(s, sig) {
  if (!sig || !sig.t || sig.t === s.tag || !s.pc) return;
  if ((sig.l || 1) !== (lane || 1)) return;
  if (sig.k === "ice") {
    if (!sig.c) return;
    if (s.peer && sig.t !== s.peer) return;
    if (!s.remote) { s.pendingIce.push(sig); return; }
    try {
      await s.pc.addIceCandidate({ candidate: sig.c, sdpMid: sig.m, sdpMLineIndex: sig.i });
    } catch (e) {}
    return;
  }
  if (!sig.d || sig.k !== (isExit ? "answer" : "offer")) return;
  if (s.peer && sig.t !== s.peer) return;
  console.log("[dion] signal " + sig.k + " gen=" + (sig.g || 0) + " n=" + (sig.n || 0) + " r=" + (sig.r || 0));
  if (isExit && sig.r && s.offerSeq && sig.r !== s.offerSeq) return;
  if (isExit && sig.q && s.offerID && sig.q !== s.offerID) return;
  if (s.peer) {
    if (isExit) return;
    var gen = sig.g || 0;
    if (gen && s.gen) {
      if (gen < s.gen) return;
      if (gen > s.gen) {
        freshPeer(s, true);
        s.gen = gen;
      }
    }
    if (s.pc) await handlePeerOffer(s, sig);
    return;
  }
  if (sig.n && s.appliedN && sig.n <= s.appliedN) return;
  var pc = s.pc;
  s.busy = true;
  try {
    await pc.setRemoteDescription(sig.k, sig.d);
    if (s.pc !== pc || !active(s)) return;
    s.peer = sig.t;
    s.gen = sig.g || 0;
    s.appliedN = sig.n || 0;
    s.replySeq = sig.n || 0;
    s.replyID = sig.q || "";
    s.remote = sig.d;
    if (!isExit) {
      await flushIce(s);
      await describe(s, "answer");
    }
  } catch (e) {
    console.log("[dion] offer apply error: " + String(e));
    if (active(s) && s.pc === pc) resetPeer(s, 1500);
  } finally {
    s.busy = false;
  }
}

async function handlePeerOffer(s, sig) {
  var n = sig.n || 0;
  if (n && s.appliedN) {
    if (n < s.appliedN) return;
    if (n === s.appliedN) {
      if (sig.d === s.remote) await announce(s, true);
      return;
    }
  }
  if (sig.d === s.remote) { await announce(s, true); return; }
  var pc = s.pc;
  s.busy = true;
  try {
    await pc.setRemoteDescription("offer", sig.d);
    if (s.pc !== pc || !active(s)) return;
    s.remote = sig.d;
    s.appliedN = n;
    s.replySeq = n;
    s.replyID = sig.q || "";
    s.pendingIce = [];
    await describe(s, "answer");
  } catch (e) {
    console.log("[dion] peer offer error: " + String(e));
    if (active(s) && s.pc === pc) resetPeer(s, 1500);
  } finally {
    s.busy = false;
  }
}

function freshPeer(s, keepPeer) {
  console.log("[dion] fresh peer keep=" + (keepPeer === true) + " policy=" + (s.policy || "auto"));
  clearTimeout(s.grace);
  clearTimeout(s.timer);
  clearTimeout(s.relayTimer);
  s.relayTimer = null;
  clearInterval(s.retry);
  s.retry = null;
  var old = s.pc;
  s.pc = null;
  s.dc = null;
  if (!keepPeer) {
    s.peer = "";
    s.gen = 0;
    s.appliedN = 0;
  }
  s.replySeq = 0;
  s.local = "";
  s.remote = "";
  s.open = false;
  s.busy = false;
  s.gathered = false;
  s.connState = "";
  s.pendingIce = [];
  s.signals = [];
  s.relayTried = false;
  if (old) { try { old.close(); } catch (e) {} }
  startPeer(s).catch(function (e) { console.log("[dion] start peer error: " + String(e)); });
}

function resetPeer(s, delay, keepPeer) {
  if (!active(s)) return;
  freshPeer(s, keepPeer === true);
  s.timer = setTimeout(function () { if (active(s) && !s.open) drop(s, "connection timeout"); }, delay || 45000);
}

async function startPeer(s) {
  var policy = s.policy || ((preferAll || !hasRelay(s.confState.ice)) ? "all" : "relay");
  var pc = s.pc = webrtc.newPeerConnection({ iceServers: s.confState.ice, iceTransportPolicy: policy });
  if (isExit) {
    s.exitGen = (s.exitGen || s.gen || 0) + 1;
    s.gen = s.exitGen;
    s.linkOfferSeq = 0;
  }
  s.gathered = false;
  s.pendingIce = [];
  pc.onicecandidate = function (candidate) {
    if (s.pc !== pc) return;
    if (!candidate) { s.gathered = true; console.log("[dion] ice gathering complete"); return; }
    console.log("[dion] ice candidate: " + String(candidate.candidate || JSON.stringify(candidate)).slice(0, 160));
  };
  if (pc.oniceconnectionstatechange !== undefined) {
    pc.oniceconnectionstatechange = function (state) {
      if (s.pc !== pc) return;
      console.log("[dion] ice state: " + state);
    };
  }
  pc.onconnectionstatechange = function (state) {
    if (s.pc !== pc) return;
    console.log("[dion] pc state: " + state);
    s.connState = state;
    if (state === "failed") { resetPeer(s, DION_OFFER_GRACE_MS); return; }
    if (state === "closed") return;
    if (state === "disconnected") {
      clearTimeout(s.grace);
      s.grace = setTimeout(function () {
        if (active(s) && s.pc === pc && s.connState !== "connected") resetPeer(s, DION_OFFER_GRACE_MS);
      }, 10000);
    } else if (state === "connected") {
      clearTimeout(s.grace);
      s.grace = null;
    }
  };
  var dc = s.dc = pc.createDataChannel("oflx", { ordered: true, negotiated: true, id: 1024 });
  dc.onopen = function () {
    if (!active(s) || s.dc !== dc) return;
    s.open = true;
    clearTimeout(s.timer);
    s.timer = null;
    clearTimeout(s.relayTimer);
    s.relayTimer = null;
    clearInterval(s.retry);
    s.retry = null;
    reconnectAttempt = 0;
    setState("connected");
  };
  dc.onmessage = function (data, isText) {
    if (active(s) && !isText) emit(data);
  };
  dc.onclose = function () {
    if (!active(s) || s.dc !== dc || s.pc !== pc) return;
    resetPeer(s, DION_OFFER_GRACE_MS);
  };
  if (policy === "relay" && !s.relayTried) {
    s.relayTried = true;
    s.relayTimer = setTimeout(function () {
      if (active(s) && s.pc === pc && !s.open) {
        console.log("[dion] relay-only attempt timed out, retrying with all candidates");
        s.policy = "all";
        preferAll = true;
        resetPeer(s, 45000, true);
        if (s.peer) {
          var resetSig = { k: "reset", t: s.tag, g: s.gen || 0 };
          if (lane > 1) resetSig.l = lane;
          sendControl(s, resetSig).catch(function () {});
        }
      }
    }, 10000);
  }
  if (isExit) {
    await describe(s, "offer");
    if (!active(s) || s.pc !== pc || s.open || s.peer) return;
    s.retry = setInterval(function () {
      if (!active(s) || s.pc !== pc || s.peer || s.open) return;
      var work = Date.now() - (s.offerAt || 0) > 30000 ? describe(s, "offer") : announce(s, true);
      work.catch(function () { if (active(s)) drop(s, "offer failed"); });
    }, 5000);
  }
}

async function connectOnce() {
  if (!running) return;
  var s = session = { tag: hexOf(randBytes(8)), sessionId: uuid() };
  setState("connecting");
  s.timer = setTimeout(function () { drop(s, "connection timeout"); }, 90000);
  try {
    s.hosts = await loadHosts();
    checkActive(s);
    console.log("[dion] step hosts");
    var ev = await resolveEvent(s.hosts);
    checkActive(s);
    s.eventId = ev.id;
    console.log("[dion] step event");
    await registerGuest(s.hosts, ev.id);
    checkActive(s);
    s.userId = await whoami(s.hosts);
    console.log("[dion] step guest");
    s.crypto = await newCryptoSession(s.hosts);
    checkActive(s);
    console.log("[dion] step crypto");
    await joinConference(s);
    checkActive(s);
    console.log("[dion] step conference");
    s.conversationId = s.confState.conversationId;
    s.ping = setInterval(function () {
      try {
        s.conference.send(JSON.stringify({ jsonrpc: "2.0", method: "client:request:im_here_confirm", params: {} }));
      } catch (e) { drop(s, "ping failed"); }
    }, 25000);
    await openChats(s);
    checkActive(s);
    console.log("[dion] step chats");
    await startPeer(s);
  } catch (e) {
    if (active(s)) drop(s, "connection failed");
    else dispose(s);
  }
}

var Transport = {
  info: function () {
    return {
      name: "DION", version: "1.1.1", reliable: true, ordered: true,
      cookieDomain: "https://dion.vc/", scopeCookiesToParentDomain: true,
      params: [
        { key: "url", label: "DION event link", type: "url", required: true },
        { key: "name", label: "Guest name", type: "text", default: "" },
        { key: "guests", label: "Guests (lanes)", type: "select", default: "1", options: ["1", "2", "4"] }
      ]
    };
  },
  open: function (cfg) {
    var params = cfg.params || {};
    var g = parseInt(params.guests || "1", 10);
    if (isNaN(g)) g = 1;
    if (g < 1 || g > 4) { setState("dead", "dion: guests must be 1..4"); return; }
    guests = g;
    var l = parseInt(params.lane || "1", 10);
    if (isNaN(l)) l = 1;
    if (l < 1 || l > guests) { setState("dead", "dion: lane must be 1..guests"); return; }
    lane = l;
    isExit = params.exit === true || params.exit === "true";
    guestName = params.name || "Гость " + hexOf(randBytes(4));
    slug = extractSlug(cfg.url || params.url || "");
    if (!slug) { setState("dead", "invalid DION event link"); return; }
    running = true;
    reconnectAttempt = 0;
    preferAll = false;
    connectOnce();
  },
  write: function (bytes) {
    var s = session;
    if (!s || !s.open) throw new Error("data channel closed");
    try { s.dc.send(bytes); }
    catch (e) { drop(s, "send failed"); throw e; }
  },
  close: function () {
    running = false;
    if (reconnectTimer) clearTimeout(reconnectTimer);
    var s = session;
    session = null;
    dispose(s);
  }
};
