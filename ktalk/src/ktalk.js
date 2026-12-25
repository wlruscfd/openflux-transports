var UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36";
var DATA_PREFIX = "OFX1.";
var HB_PREFIX = "OFXH.";
var ALNUM = "abcdefghijklmnopqrstuvwxyz0123456789";
var ALNUM_UP = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

function hashBytes(str) {
  return new Uint8Array(crypto.sha256(text.encode(str)));
}

function randChars(n, alphabet) {
  var out = "";
  var round = 0;
  while (out.length < n) {
    var h = hashBytes(String(Math.random()) + "|" + String(Math.random()) + "|" + Date.now() + "|" + (round++));
    for (var i = 0; i < h.length && out.length < n; i++) out += alphabet.charAt(h[i] % alphabet.length);
  }
  return out;
}

function xmlAttr(tag, name) {
  var m = new RegExp(name + "\\s*=\\s*([\"'])([\\s\\S]*?)\\1").exec(tag);
  return m ? m[2] : null;
}

function xmlText(frame, name) {
  var m = new RegExp("<" + name + "\\b[^>]*>([\\s\\S]*?)<\\/" + name + ">").exec(frame);
  return m ? m[1] : null;
}

var Transport = {
  info: function () {
    return {
      name: "Толк (ktalk)",
      version: "0.1.1",
      cookieDomain: "",
      mtu: 0,
      reliable: true,
      ordered: true,
      params: [
        { key: "url", label: "Ссылка на комнату Толка", type: "url", required: true,
          placeholder: "https://<домен>.ktalk.ru/<комната>",
          description: "Ссылка вида https://m12fcbi1.ktalk.ru/ojyyij04nwfb. Обе стороны входят в одну комнату." },
        { key: "name", label: "Имя в комнате", type: "text", required: false,
          description: "Как участник подписывается в комнате. По умолчанию случайное." },
        { key: "sessions", label: "Соединений", type: "number", default: 1, min: 1, max: 4, group: "Скорость",
          description: "Сколько гостевых подключений открыть. Каждое добавляет полосу, но и участника в комнате." },
        { key: "chunkBytes", label: "Размер чанка, байт", type: "number", default: 131072, min: 4096, max: 131072, group: "Скорость",
          description: "Сколько данных туннеля уходит в одно XMPP-сообщение (до base64)." },
        { key: "flushMs", label: "Задержка сборки, мс", type: "number", default: 5, min: 1, max: 100, advanced: true,
          description: "Пауза перед отправкой неполного чанка: меньше - ниже задержка, больше - меньше сообщений." },
        { key: "maxMsgPerSec", label: "Сообщений в секунду", type: "number", default: 40, min: 5, max: 200, advanced: true,
          description: "Потолок частоты сообщений: сервер комнаты ограничивает её всплеском ~1024 сообщения." },
        { key: "readTimeoutMs", label: "Таймаут чтения, мс", type: "number", default: 20000, min: 5000, max: 120000, advanced: true,
          description: "Молчание сокета дольше этого считается обрывом и запускает переподключение." },
        { key: "xmppDomain", label: "XMPP-домен", type: "text", default: "meet.jitsi", advanced: true },
        { key: "mucDomain", label: "MUC-домен", type: "text", default: "muc.meet.jitsi", advanced: true },
      ],
    };
  },

  open: async function (cfg) {
    this._cfg = cfg || {};
    this._params = (cfg && cfg.params) || {};
    this._closed = false;
    this._conns = [];
    this._buf = [];
    this._bufLen = 0;
    this._lastSeq = {};
    this._hbSeen = {};
    this._everHeard = false;
    this._rr = 0;
    this._reconnects = 0;

    var u = url.parse(String(cfg.url || ""));
    this._origin = u.protocol + "//" + u.host;
    var path = String(u.pathname || "").replace(/^\/+/, "").replace(/\/+$/, "");
    this._roomName = path.split("/").pop();
    if (!u.host || !this._roomName) throw new Error("a room link is required: https://<host>.ktalk.ru/<room>");

    this._chunkBytes = Math.max(4096, Math.min(131072, Number(this._params.chunkBytes) || 131072));
    this._flushMs = Math.max(1, Math.min(100, Number(this._params.flushMs) || 5));
    this._maxMsgPerSec = Math.max(5, Math.min(200, Number(this._params.maxMsgPerSec) || 40));
    this._readTimeoutMs = Math.max(5000, Math.min(120000, Number(this._params.readTimeoutMs) || 20000));
    this._flushTimer = null;
    this._sentAt = [];
    this._sessions = Math.max(1, Math.min(4, Number(this._params.sessions) || 1));
    this._xmppDomain = String(this._params.xmppDomain || "meet.jitsi");
    this._mucDomain = String(this._params.mucDomain || "muc.meet.jitsi");
    this._displayName = String(this._params.name || ("OpenFlux " + randChars(4, ALNUM)));
    this._secret = randChars(15, ALNUM_UP);
    this._sid = randChars(10, ALNUM);

    setState("connecting");
    this._connect();
  },

  _connect: async function () {
    if (this._closed || this._joining) return;
    this._joining = true;
    try {
      await this._joinRoom();
    } catch (e) {
      this._joining = false;
      if (this._closed) return;
      this._reconnects++;
      setState(this._conns.length ? "degraded" : "reconnecting", "ktalk: " + String(e && e.message || e));
      var self = this;
      var delay = Math.min(15000, 500 * Math.pow(2, Math.min(this._reconnects - 1, 5)));
      if (this._joinTimer) clearTimeout(this._joinTimer);
      this._joinTimer = setTimeout(function () { self._joinTimer = null; self._connect(); }, delay);
      return;
    }
    this._joining = false;
    if (this._closed) return;
    this._reconnects = 0;
    if (this._joinTimer) { clearTimeout(this._joinTimer); this._joinTimer = null; }
    if (!this._conns.length) {
      for (var i = 0; i < this._sessions; i++) this._newConn(i);
    }
    for (var j = 0; j < this._conns.length; j++) {
      if (!this._conns[j].alive && !this._conns[j].pending) this._connectConn(this._conns[j]);
    }
    this._ensureTimers();
  },

  _joinRoom: async function () {
    var self = this;
    this._session = http.newSession();
    var fetchFn = function (opts) { return self._session.fetch(opts); };
    var headers = { "Accept": "application/json", "User-Agent": UA, "Origin": this._origin };
    var room = await fetchFn({
      url: this._origin + "/api/rooms/" + encodeURIComponent(this._roomName),
      method: "GET",
      headers: headers,
    });
    if (room.status !== 200) throw new Error("room: http " + room.status);
    var info = JSON.parse(room.body);
    if (!info || !info.conferenceId) throw new Error("room: no conferenceId");
    if (info.allowAnonymous === false) throw new Error("комната закрыта для гостей - включите анонимный доступ");
    this._confId = info.conferenceId;

    var auth = await fetchFn({
      url: this._origin + "/api/authorize/session",
      method: "POST",
      headers: { "Accept": "application/json", "Content-Type": "application/json", "User-Agent": UA, "Origin": this._origin },
      body: JSON.stringify({ name: this._displayName, anonymousSecret: this._secret, consentOnCreate: true }),
    });
    if (auth.status !== 200) throw new Error("authorize: http " + auth.status);
    var authData = JSON.parse(auth.body);
    if (!authData || !authData.token) throw new Error("authorize: no token");
    this._token = authData.token;

    this._cookieHeader = "";
    try {
      var jar = this._session.cookies.get(this._origin + "/");
      var parts = [];
      for (var k in jar) {
        if (Object.prototype.hasOwnProperty.call(jar, k) && k) parts.push(k + "=" + jar[k]);
      }
      this._cookieHeader = parts.join("; ");
    } catch (e) {}
    this._roomJid = this._confId + "@" + this._mucDomain;
  },

  _newConn: function (idx) {
    var conn = {
      idx: idx,
      sid: this._sid + "-" + idx,
      seq: 0,
      sock: null,
      nick: "",
      alive: false,
      joined: false,
      pending: false,
      stage: "stream1",
      bindId: "bind" + idx,
      pingId: 0,
      lastRecv: 0,
      retry: 0,
      timer: null,
    };
    this._conns.push(conn);
  },

  _connectConn: async function (conn) {
    if (this._closed || conn.pending || conn.alive) return;
    if (conn.timer) { clearTimeout(conn.timer); conn.timer = null; }
    conn.pending = true;
    conn.joined = false;
    conn.alive = false;
    conn.nick = "ofx" + randChars(8, ALNUM);
    conn.stage = "stream1";
    var headers = {
      "Origin": this._origin,
      "User-Agent": UA,
      "Sec-WebSocket-Protocol": "xmpp",
    };
    if (this._cookieHeader) headers["Cookie"] = this._cookieHeader;
    var wsUrl = this._origin.replace(/^http/, "ws") + "/jitsi/xmpp-websocket?room=" +
      encodeURIComponent(this._confId) + "&sessionToken=" + encodeURIComponent(this._token);
    try {
      conn.sock = await ws.open(wsUrl, headers, { readTimeoutMs: this._readTimeoutMs });
    } catch (e) {
      conn.pending = false;
      this._scheduleReconnect(conn, String(e && e.message || e));
      return;
    }
    if (this._closed) { try { conn.sock.close(); } catch (e) {} conn.sock = null; conn.pending = false; return; }
    conn.pending = false;
    var self = this;
    var sockRef = conn.sock;
    sockRef.onmessage = function (frame) { self._onFrame(conn, frame); };
    sockRef.onclose = function (reason) {
      if (conn.sock !== sockRef) return;
      conn.sock = null;
      conn.alive = false;
      conn.joined = false;
      if (self._closed) return;
      self._scheduleReconnect(conn, "socket closed: " + reason);
    };
    this._sendRaw(conn, "<open xmlns='urn:ietf:params:xml:ns:xmpp-framing' to='" + this._xmppDomain + "' version='1.0'/>");
  },

  _scheduleReconnect: function (conn, why) {
    if (this._closed) return;
    conn.retry = (conn.retry || 0) + 1;
    this._reconnects++;
    var delay = Math.min(15000, 500 * Math.pow(2, Math.min(conn.retry - 1, 5)));
    this._syncState(why);
    var self = this;
    if (conn.timer) clearTimeout(conn.timer);
    conn.timer = setTimeout(function () {
      conn.timer = null;
      if (self._closed) return;
      if (conn.retry >= 3) {
        conn.retry = 0;
        self._connect();
        return;
      }
      self._connectConn(conn);
    }, delay);
  },

  _sendRaw: function (conn, stanza) {
    if (!conn.sock) throw new Error("no socket");
    conn.lastSend = Date.now();
    conn.sock.send(stanza);
  },

  _onFrame: function (conn, frame) {
    if (typeof frame !== "string") return;
    conn.lastRecv = Date.now();
    var s = frame.trim();
    if (!s) return;
    if (s.indexOf("<features") >= 0) {
      if (conn.stage === "stream1") {
        this._sendRaw(conn, "<auth xmlns='urn:ietf:params:xml:ns:xmpp-sasl' mechanism='ANONYMOUS'/>");
        conn.stage = "auth";
      } else if (conn.stage === "stream2") {
        this._sendRaw(conn, "<iq type='set' id='" + conn.bindId + "'><bind xmlns='urn:ietf:params:xml:ns:xmpp-bind'/></iq>");
        conn.stage = "bind";
      }
      return;
    }
    if (s.indexOf("<success") >= 0) {
      this._sendRaw(conn, "<open xmlns='urn:ietf:params:xml:ns:xmpp-framing' to='" + this._xmppDomain + "' version='1.0'/>");
      conn.stage = "stream2";
      return;
    }
    if (s.indexOf("<failure") >= 0 || s.indexOf("<error") >= 0 && s.indexOf("<iq") < 0) {
      conn.stage = "failed";
      try { conn.sock.close(); } catch (e) {}
      return;
    }
    if (s.indexOf("<iq") >= 0) {
      if (s.indexOf("id=\"" + conn.bindId + "\"") >= 0 || s.indexOf("id='" + conn.bindId + "'") >= 0) {
        this._sendRaw(conn, "<presence to='" + this._roomJid + "/" + conn.nick + "'><x xmlns='http://jabber.org/protocol/muc'/></presence>");
        conn.stage = "presence";
      }
      return;
    }
    if (s.indexOf("<presence") >= 0) {
      if (conn.stage === "presence" && s.indexOf("/" + conn.nick) >= 0) {
        conn.joined = true;
        conn.alive = true;
        conn.retry = 0;
        conn.stage = "joined";
        this._syncState("");
        if (this._bufLen > 0) this._scheduleFlush(1);
      }
      return;
    }
    if (s.indexOf("<message") >= 0) {
      this._onMessage(s);
      return;
    }
    if (s.indexOf("<close") >= 0) {
      conn.alive = false;
      return;
    }
  },

  _onMessage: function (frame) {
    var openTag = /^<message\b([^>]*)>/.exec(frame);
    if (!openTag) return;
    var body = xmlText(frame, "body");
    if (!body) return;
    if (body.indexOf(HB_PREFIX) === 0) {
      var hp = body.slice(HB_PREFIX.length).split(".");
      if (hp.length >= 2 && hp[0] !== this._sid && hp[0].indexOf(this._sid + "-") !== 0) {
        this._hbSeen[hp[0]] = Date.now();
        this._everHeard = true;
      }
      return;
    }
    if (body.indexOf(DATA_PREFIX) !== 0) return;
    var rest = body.slice(DATA_PREFIX.length);
    var p1 = rest.indexOf(".");
    if (p1 < 0) return;
    var sid = rest.slice(0, p1);
    var rest2 = rest.slice(p1 + 1);
    var p2 = rest2.indexOf(".");
    if (p2 < 0) return;
    var seq = Number(rest2.slice(0, p2));
    var b64 = rest2.slice(p2 + 1);
    if (!(seq > 0)) return;
    if (sid === this._sid || sid.indexOf(this._sid + "-") === 0) return;
    var bytes;
    try { bytes = new Uint8Array(base64.decode(b64)); } catch (e) { return; }
    var parts = [];
    var off = 0;
    while (off + 4 <= bytes.length) {
      var n = ((bytes[off] << 24) | (bytes[off + 1] << 16) | (bytes[off + 2] << 8) | bytes[off + 3]) >>> 0;
      off += 4;
      if (n === 0 || off + n > bytes.length) return;
      parts.push(bytes.subarray(off, off + n));
      off += n;
    }
    if (!parts.length) return;
    if (this._lastSeq[sid] !== undefined && seq <= this._lastSeq[sid]) return;
    this._lastSeq[sid] = seq;
    for (var i = 0; i < parts.length; i++) emit(parts[i]);
  },

  _pickConn: function () {
    var n = this._conns.length;
    for (var i = 0; i < n; i++) {
      var c = this._conns[(this._rr + i) % n];
      if (c.alive && c.joined && c.sock) {
        this._rr = (this._rr + i + 1) % n;
        return c;
      }
    }
    return null;
  },

  _hasConn: function () {
    for (var i = 0; i < this._conns.length; i++) {
      var c = this._conns[i];
      if (c.alive && c.joined && c.sock) return true;
    }
    return false;
  },

  write: function (bytes) {
    if (this._closed) throw new Error("closed");
    this._buf.push(new Uint8Array(bytes));
    this._bufLen += bytes.byteLength;
    if (!this._hasConn()) {
      this._scheduleFlush(100);
      return;
    }
    if (this._bufLen >= this._chunkBytes) {
      this._flush();
      return;
    }
    this._scheduleFlush(this._flushMs);
  },

  _scheduleFlush: function (ms) {
    if (this._flushTimer || this._closed) return;
    var self = this;
    this._flushTimer = setTimeout(function () {
      self._flushTimer = null;
      try { self._flush(); } catch (e) { self._scheduleFlush(100); }
    }, ms);
  },

  _flush: function () {
    if (this._bufLen === 0) return;
    var conn = this._pickConn();
    if (!conn) {
      this._scheduleFlush(100);
      return;
    }
    var now = Date.now();
    while (this._sentAt.length && now - this._sentAt[0] > 1000) this._sentAt.shift();
    var sent = 0;
    while (this._bufLen > 0 && sent < 4) {
      if (this._sentAt.length >= this._maxMsgPerSec) {
        this._scheduleFlush(50);
        return;
      }
      var segments = [];
      var total = 0;
      var walk = 0;
      var remain = this._chunkBytes;
      while (walk < this._buf.length && remain > 0) {
        var head = this._buf[walk];
        var part = head.length <= remain ? head : head.subarray(0, remain);
        segments.push(part);
        total += part.length;
        remain -= part.length;
        walk++;
        if (part.length < head.length) break;
      }
      if (!segments.length) return;
      var framed = new Uint8Array(total + 4 * segments.length);
      var off = 0;
      for (var i = 0; i < segments.length; i++) {
        var seg = segments[i];
        var n = seg.length;
        framed[off] = (n >>> 24) & 255;
        framed[off + 1] = (n >>> 16) & 255;
        framed[off + 2] = (n >>> 8) & 255;
        framed[off + 3] = n & 255;
        off += 4;
        framed.set(seg, off);
        off += n;
      }
      try {
        this._sendRaw(conn, "<message to='" + this._roomJid + "' type='groupchat'><body>" +
          DATA_PREFIX + conn.sid + "." + (conn.seq + 1) + "." + base64.encode(framed) + "</body></message>");
      } catch (e) {
        this._scheduleFlush(100);
        return;
      }
      conn.seq++;
      this._sentAt.push(now);
      sent++;
      var left = total;
      while (left > 0) {
        var h = this._buf[0];
        if (h.length <= left) { left -= h.length; this._buf.shift(); }
        else { this._buf[0] = h.subarray(left); left = 0; }
      }
      this._bufLen -= total;
    }
    if (this._bufLen > 0) this._scheduleFlush(1);
  },

  _ensureTimers: function () {
    var self = this;
    if (!this._hbTimer) {
      this._hbTimer = setInterval(function () { self._heartbeat(); }, 10000);
    }
    if (!this._pingTimer) {
      this._pingTimer = setInterval(function () { self._ping(); }, 8000);
    }
  },

  _heartbeat: function () {
    if (this._closed) return;
    var conn = this._pickConn();
    if (!conn) return;
    try {
      this._sendRaw(conn, "<message to='" + this._roomJid + "' type='groupchat'><body>" +
        HB_PREFIX + conn.sid + "." + Date.now() + "</body></message>");
    } catch (e) {}
    var now = Date.now();
    var peers = 0;
    for (var k in this._hbSeen) {
      if (now - this._hbSeen[k] > 60000) delete this._hbSeen[k];
      else peers++;
    }
    if (peers > 0) {
      setState("connected", "peers=" + peers);
    } else if (this._everHeard) {
      setState("degraded", "room silent: no peer heartbeats");
    }
  },

  _ping: function () {
    if (this._closed) return;
    for (var i = 0; i < this._conns.length; i++) {
      var conn = this._conns[i];
      if (!conn.alive || !conn.joined || !conn.sock) continue;
      conn.pingId++;
      try {
        this._sendRaw(conn, "<iq type='get' id='ping" + conn.idx + "-" + conn.pingId + "' to='" +
          this._xmppDomain + "'><ping xmlns='urn:xmpp:ping'/></iq>");
      } catch (e) {}
    }
  },

  _syncState: function (msg) {
    if (this._closed) return;
    var alive = 0;
    for (var i = 0; i < this._conns.length; i++) if (this._conns[i].joined) alive++;
    if (alive > 0) {
      setState(alive === this._conns.length ? "connected" : "degraded",
        msg || (alive + " of " + this._conns.length + " sessions up"));
    } else {
      setState("reconnecting", msg || "no live sessions");
    }
  },

  close: function () {
    this._closed = true;
    if (this._joinTimer) { clearTimeout(this._joinTimer); this._joinTimer = null; }
    if (this._flushTimer) { clearTimeout(this._flushTimer); this._flushTimer = null; }
    if (this._hbTimer) { clearInterval(this._hbTimer); this._hbTimer = null; }
    if (this._pingTimer) { clearInterval(this._pingTimer); this._pingTimer = null; }
    for (var i = 0; i < this._conns.length; i++) {
      var c = this._conns[i];
      if (c.timer) { clearTimeout(c.timer); c.timer = null; }
      if (c.sock) { try { c.sock.close(); } catch (e) {} c.sock = null; }
    }
    this._conns = [];
  },

  onEvent: function (kind) {
    if (kind === "cookiesApplied" && !this._closed) {
      setState("reconnecting", "cookies applied");
      for (var i = 0; i < this._conns.length; i++) {
        var c = this._conns[i];
        if (c.timer) { clearTimeout(c.timer); c.timer = null; }
        if (c.sock) { try { c.sock.close(); } catch (e) {} c.sock = null; }
        c.joined = false;
        c.alive = false;
        c.stage = "stream1";
      }
      this._connect();
    }
  },
};
