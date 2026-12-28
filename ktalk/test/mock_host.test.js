const fs = require('fs');
const vm = require('vm');
const crypto = require('crypto');

const path = require('path');
const src = fs.readFileSync(process.argv[2] || path.join(__dirname, '..', 'src', 'ktalk.js'), 'utf8');

function makeEnv() {
  const sent = [];
  const emitted = [];
  const states = [];
  const env = {};
  const ctx = vm.createContext({ console, Uint8Array, ArrayBuffer, Math, Date, JSON, Number, String, Object, Promise, Error, RegExp, setTimeout, clearTimeout, setInterval, clearInterval });
  ctx.base64 = {
    encode(bytes) {
      const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
      return Buffer.from(u8).toString('base64');
    },
    decode(s) {
      const b = Buffer.from(String(s), 'base64');
      return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
    },
  };
  ctx.text = {
    encode(s) { const b = Buffer.from(String(s), 'utf8'); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); },
    decode(b) { return Buffer.from(b instanceof Uint8Array ? b : new Uint8Array(b)).toString('utf8'); },
  };
  ctx.crypto = {
    sha256(b) { const h = crypto.createHash('sha256').update(Buffer.from(b instanceof Uint8Array ? b : new Uint8Array(b))).digest(); return h.buffer.slice(h.byteOffset, h.byteOffset + h.byteLength); },
  };
  ctx.url = {
    parse(s) { const u = new URL(s); return { protocol: u.protocol, host: u.host, pathname: u.pathname, href: u.href }; },
  };
  let failSends = false;
  const sockets = [];
  ctx.http = {
    newSession() {
      return {
        async fetch(opts) {
          if (opts.url.includes('/api/rooms/')) {
            return { status: 200, body: JSON.stringify({ conferenceId: 'conf123', allowAnonymous: true }) };
          }
          if (opts.url.includes('/api/authorize/session')) {
            return { status: 200, body: JSON.stringify({ token: 'tok-' + (env.authCount = (env.authCount || 0) + 1) }) };
          }
          return { status: 404, body: '' };
        },
        cookies: { get() { return {}; } },
      };
    },
  };
  ctx.ws = {
    open(url, headers, opts) {
      return new Promise((resolve, reject) => {
        if (env.failOpen > 0) { env.failOpen--; reject(new Error('open failed')); return; }
        env.gotStream = false;
        const sock = {
          url, headers, sent: [], closed: false,
          onmessage: null, onclose: null,
          send(t) {
            if (failSends) throw new Error('socket send failed');
            this.sent.push(String(t));
            sent.push(String(t));
            respond(String(t), this);
          },
          close() {
            this.closed = true;
            setTimeout(() => { if (this.onclose) this.onclose('closed'); }, 1);
          },
        };
        sockets.push(sock);
        resolve(sock);
      });
    },
  };
  function respond(frame, sock) {
    const emitFrame = (f) => setTimeout(() => { if (sock.onmessage && !sock.closed) sock.onmessage(f); }, 0);
    if (frame.includes("<open") && !env.gotStream) {
      env.gotStream = true;
      emitFrame("<open xmlns='urn:ietf:params:xml:ns:xmpp-framing' from='meet.jitsi' id='s1' version='1.0'/>");
      emitFrame("<features xmlns='http://etherx.jabber.org/streams'><mechanisms><mechanism>ANONYMOUS</mechanism></mechanisms></features>");
    } else if (frame.includes('<auth')) {
      emitFrame('<success xmlns="urn:ietf:params:xml:ns:xmpp-sasl" />');
    } else if (frame.includes("<open") && env.gotStream) {
      emitFrame("<open xmlns='urn:ietf:params:xml:ns:xmpp-framing' from='meet.jitsi' id='s2' version='1.0'/>");
      emitFrame("<features xmlns='http://etherx.jabber.org/streams'><mechanisms><mechanism>ANONYMOUS</mechanism></mechanisms></features>");
    } else if (frame.includes('<bind')) {
      const id = (frame.match(/id=['"]([^'"]+)['"]/) || [])[1];
      emitFrame("<iq type='result' id='" + id + "'><bind><jid>anon@meet.jitsi/x</jid></bind></iq>");
    } else if (frame.includes('<presence')) {
      const to = (frame.match(/to=['"]([^'"]+)['"]/) || [])[1];
      emitFrame("<presence from='" + to + "' to='anon@meet.jitsi/x'><x xmlns='http://jabber.org/protocol/muc#user'/></presence>");
    }
  }
  ctx.emit = (b) => emitted.push(Buffer.from(b instanceof Uint8Array ? b : new Uint8Array(b)));
  ctx.setState = (s, e) => { states.push({ s, e }); env.lastState = s; };
  ctx.raise = () => {};
  ctx.setTimeout = (fn, ms) => setTimeout(fn, ms);
  ctx.clearTimeout = (id) => clearTimeout(id);
  ctx.setInterval = (fn, ms) => setInterval(fn, ms);
  ctx.clearInterval = (id) => clearInterval(id);
  env.ctx = ctx; env.sent = sent; env.emitted = emitted; env.states = states; env.sockets = sockets;
  env.setFailSends = (v) => { failSends = v; };
  env.resetStream = () => { env.gotStream = false; };
  vm.runInContext(src, ctx);
  return env;
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

function dataPayloads(sent) {
  const out = [];
  for (const f of sent) {
    const m = /<body>OFX1\.([^.<]+)\.(\d+)\.([A-Za-z0-9+/=]+)<\/body>/.exec(f);
    if (!m) continue;
    const raw = Buffer.from(m[3], 'base64');
    const segs = [];
    for (let off = 0; off + 4 <= raw.length;) {
      const n = raw.readUInt32BE(off); off += 4;
      if (!n || off + n > raw.length) break;
      segs.push(raw.subarray(off, off + n)); off += n;
    }
    out.push({ sid: m[1], seq: Number(m[2]), segs: segs.map(s => s.toString()) });
  }
  return out;
}

async function main() {
  let failures = 0;
  const check = (name, cond, detail) => { console.log((cond ? 'PASS ' : 'FAIL ') + name + (detail ? ' :: ' + detail : '')); if (!cond) failures++; };

  // Test 1: write() must not duplicate a packet when flush fails after buffering
  {
    const env = makeEnv();
    const T = env.ctx.Transport;
    const cfg = { url: 'https://x.ktalk.ru/room', params: { chunkBytes: '4096', flushMs: '1' } };
    await T.open(cfg);
    await sleep(150);
    check('t1 connected', env.lastState === 'connected', env.lastState + ' ' + JSON.stringify(env.states.slice(-3)));
    env.setFailSends(true);
    const pkt = new Uint8Array(5000).fill(65);
    let threw = false;
    try { T.write(pkt); } catch (e) { threw = true; }
    console.log('write threw:', threw);
    env.setFailSends(false);
    if (threw) { try { T.write(pkt); } catch (e) { console.log('retry threw', String(e)); } }
    await sleep(300);
    const payloads = dataPayloads(env.sent);
    const count = payloads.filter(p => p.segs.join('').length === 5000 && p.segs.join('').startsWith('AAAA')).length;
    const total = payloads.reduce((s, p) => s + p.segs.reduce((a, x) => a + x.length, 0), 0);
    check('t1 exactly one copy of packet after flush error + retry', total === 5000, 'total=' + total + ' msgs=' + payloads.length);
    T.close();
  }

  // Test 2: buffered data must flush after reconnect when ws.send failed
  {
    const env = makeEnv();
    const T = env.ctx.Transport;
    await T.open({ url: 'https://x.ktalk.ru/room', params: { chunkBytes: '4096', flushMs: '1' } });
    await sleep(150);
    env.setFailSends(true);
    const pkt = new Uint8Array(5000).fill(66);
    try { T.write(pkt); } catch (e) {}
    env.setFailSends(false);
    await sleep(120);
    const total = dataPayloads(env.sent).reduce((s, p) => s + p.segs.reduce((a, x) => a + x.length, 0), 0);
    check('t2 pending flushed exactly once after send recovers', total === 5000, 'total=' + total);
    T.close();
  }

  // Test 3: malformed base64 must not consume the sequence number
  {
    const env = makeEnv();
    const T = env.ctx.Transport;
    await T.open({ url: 'https://x.ktalk.ru/room', params: { flushMs: '1' } });
    await sleep(150);
    const sock = env.sockets[env.sockets.length - 1];
    const bad = "<message type='groupchat'><body>OFX1.PEERSID.5.!!!!notbase64</body></message>";
    sock.onmessage(bad);
    const frame = (() => {
      const seg = Buffer.alloc(3, 67);
      const raw = Buffer.alloc(4 + seg.length);
      raw.writeUInt32BE(seg.length, 0); seg.copy(raw, 4);
      return "<message type='groupchat'><body>OFX1.PEERSID.5." + raw.toString('base64') + "</body></message>";
    })();
    sock.onmessage(frame);
    await sleep(20);
    check('t3 valid seq after malformed message is delivered', env.emitted.length === 1 && env.emitted[0].toString() === 'CCC', 'emitted=' + env.emitted.length);
    T.close();
  }

  // Test 4: reconnect after socket close refreshes after repeated dial failures
  {
    const env = makeEnv();
    const T = env.ctx.Transport;
    await T.open({ url: 'https://x.ktalk.ru/room', params: { flushMs: '1' } });
    await sleep(150);
    const before = env.authCount;
    env.failOpen = 3;
    env.resetStream();
    const sock = env.sockets[env.sockets.length - 1];
    sock.close();
    await sleep(6000);
    check('t4 authorize called again after repeated dial failures', env.authCount > before, 'authCount ' + before + ' -> ' + env.authCount + ', state=' + env.lastState);
    T.close();
  }

  // Test 5: default display name is neutral and explicit name is preserved
  {
    const env = makeEnv();
    const T = env.ctx.Transport;
    await T.open({ url: 'https://x.ktalk.ru/room', params: { flushMs: '1' } });
    const name = T._displayName;
    check('t5 default display name is neutral', !name.includes('OpenFlux') && /^Гость [a-z0-9]{4}$/.test(name), name);
    T.close();
    const env2 = makeEnv();
    const T2 = env2.ctx.Transport;
    await T2.open({ url: 'https://x.ktalk.ru/room', params: { name: 'Мой гость', flushMs: '1' } });
    check('t5 explicit display name is preserved', T2._displayName === 'Мой гость', T2._displayName);
    check('t5 info version is 0.1.2', T2.info().version === '0.1.2', T2.info().version);
    T2.close();
  }

  console.log(failures === 0 ? 'ALL PASS' : failures + ' FAILURES');
  process.exit(failures === 0 ? 0 : 1);
}
main().catch(e => { console.error(e); process.exit(2); });
