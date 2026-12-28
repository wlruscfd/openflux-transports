const fs = require('fs');
const path = require('path');
const vm = require('vm');
const zlib = require('zlib');

const srcPath = process.env.BITRIX_CALL_SRC || process.argv[2] || path.join(__dirname, '..', 'src', 'bitrix-call.js');
const SRC = fs.readFileSync(srcPath, 'utf8');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const toBuf = (value) => Buffer.from(value instanceof Uint8Array ? value : new Uint8Array(value));
const toArrayBuffer = (buf) => {
  const out = new Uint8Array(buf.length);
  out.set(buf);
  return out.buffer;
};
const b64url = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
const makeJwt = (payload) => 'h.' + b64url(payload) + '.s';

function makeEnv() {
  const sent = [];
  const emitted = [];
  const states = [];
  const sockets = [];
  const ctx = vm.createContext({
    console: { log() {}, warn() {}, error() {} },
    Uint8Array, ArrayBuffer, DataView, Math, Date, JSON, Number, String, Object, Array, Promise, Error, RegExp, Map, Set,
    setTimeout, clearTimeout, setInterval, clearInterval,
  });
  if (vm.runInContext('typeof self', ctx) !== 'undefined') throw new Error('global self must be absent for this test');
  ctx.base64 = {
    encode(bytes) { return toBuf(bytes).toString('base64'); },
    decode(s) {
      const buf = Buffer.from(String(s), 'base64');
      return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    },
  };
  ctx.text = {
    encode(s) {
      const buf = Buffer.from(String(s), 'utf8');
      return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    },
    decode(b) { return toBuf(b).toString('utf8'); },
  };
  ctx.gzip = {
    compress(bytes) { return toArrayBuffer(zlib.gzipSync(toBuf(bytes))); },
    decompress(bytes) { return toArrayBuffer(zlib.gunzipSync(toBuf(bytes))); },
  };
  ctx.setState = (state, error) => { states.push({ state, error }); ctx.lastState = state; };
  ctx.emit = (bytes) => { emitted.push(toBuf(bytes)); };
  let joinCalls = 0;
  ctx.http = {
    async fetch(req) {
      if (String(req.url).includes('/v2/join')) {
        joinCalls++;
        return { status: 200, body: JSON.stringify({ result: { mediaServerUrl: 'wss://media.example/ws', roomData: 'room-data' } }) };
      }
      return { status: 404, body: '{}' };
    },
  };
  ctx.ws = {
    async open(url) {
      const sock = {
        url, closed: false, sent: [], onmessage: null, onclose: null,
        send(text) { if (this.closed) throw new Error('closed'); this.sent.push(String(text)); sent.push(String(text)); },
        close() { this.closed = true; },
      };
      sockets.push(sock);
      return sock;
    },
  };
  ctx.webrtc = {
    newPeerConnection() {
      return {
        closed: false,
        onicecandidate: null, onconnectionstatechange: null, oniceconnectionstatechange: null, ondatachannel: null,
        close() { this.closed = true; },
        createDataChannel() { return { send() {}, close() {} }; },
        addIceCandidate() {},
        async setRemoteDescription() {},
        async createAnswer() { return 'answer'; },
        async setLocalDescription() {},
      };
    },
  };
  vm.runInContext(SRC, ctx);
  return { ctx, sent, emitted, states, sockets, joinCalls: () => joinCalls };
}

const waitUntil = async (fn, ms = 3000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return true;
    await sleep(10);
  }
  return !!fn();
};
const callFrames = (sent, sid) => {
  const out = [];
  for (const text of sent) {
    try {
      const m = JSON.parse(text);
      const inner = JSON.parse(m.sendMessage.message);
      if (inner.eventName === 'Call::openflux' && inner.sid === sid) out.push(Buffer.from(inner.d, 'base64'));
    } catch {}
  }
  return out;
};
const busMessage = (sid, seq, z, bytes) =>
  JSON.stringify({
    newMessage: {
      message: JSON.stringify({ eventName: 'Call::openflux', sid, seq, z, d: Buffer.from(bytes).toString('base64') }),
    },
  });

async function main() {
  let failures = 0;
  const check = (name, cond, detail = '') => {
    console.log((cond ? 'PASS ' : 'FAIL ') + name + (detail ? ' :: ' + detail : ''));
    if (!cond) failures++;
  };
  const env = makeEnv();
  const T = env.ctx.Transport;
  const info = T.info();
  check('info version and identity', info.name === 'bitrix-call' && info.version === '1.5.4', info.name + '/' + info.version);
  const userToken = makeJwt({ id: 'u1', chatId: '42' });
  const callToken = makeJwt({ id: 'c1', chatId: '42' });
  T.open({ url: 'https://portal.example/video/1', params: { url: 'https://portal.example/video/1', tokens: userToken + '|' + callToken, chunkMs: 20 } });
  check('socket opened', await waitUntil(() => env.sockets.length > 0));
  const sock = env.sockets[0];
  sock.onmessage(JSON.stringify({ joinResponse: { localParticipant: { sid: 'S1' }, iceServers: [] } }));
  check('connected', await waitUntil(() => env.ctx.lastState === 'connected'));

  const outbound = Buffer.alloc(2500);
  for (let i = 0; i < outbound.length; i++) outbound[i] = i & 255;
  T.write(outbound);
  check('outbound sent', await waitUntil(() => {
    const frames = callFrames(env.sent, 'S1');
    return frames.reduce((n, f) => n + f.length, 0) >= outbound.length;
  }));
  const outFrames = callFrames(env.sent, 'S1');
  check('outbound chunking 2000+500', outFrames.length === 2 && outFrames[0].length === 2000 && outFrames[1].length === 500, outFrames.map((f) => f.length).join('+'));
  check('outbound bytes exact', Buffer.concat(outFrames).equals(outbound));

  const inbound = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  let inboundError = '';
  try {
    sock.onmessage(busMessage('S2', 1, 0, inbound));
  } catch (e) {
    inboundError = String(e && e.name ? e.name + ': ' + e.message : e);
  }
  check('inbound uncompressed emitted without error', !inboundError && await waitUntil(() => env.emitted.length === 1), 'error=' + JSON.stringify(inboundError));
  check('inbound uncompressed bytes exact', env.emitted.length === 1 && env.emitted[0].equals(inbound));
  const afterRaw = T._emittedBytes;

  let dupError = '';
  try {
    sock.onmessage(busMessage('S2', 1, 0, inbound));
  } catch (e) {
    dupError = String(e && e.name ? e.name + ': ' + e.message : e);
  }
  await sleep(60);
  check('duplicate sid:seq deduplicated', !dupError && env.emitted.length === 1 && T._emittedBytes === afterRaw, 'emitted=' + env.emitted.length + ' bytes=' + T._emittedBytes);

  const otherPayload = Buffer.from('same seq other sid');
  sock.onmessage(busMessage('S3', 1, 0, otherPayload));
  check('dedup key includes sid', await waitUntil(() => env.emitted.length === 2) && env.emitted[1].equals(otherPayload));

  const compressedPayload = Buffer.from('compressed inbound payload: 0123456789 abcdefghijklmnopqrstuvwxyz', 'utf8');
  const compressed = zlib.gzipSync(compressedPayload);
  let gzipError = '';
  try {
    sock.onmessage(busMessage('S2', 2, 1, compressed));
  } catch (e) {
    gzipError = String(e && e.name ? e.name + ': ' + e.message : e);
  }
  check('inbound gzip emitted without error', !gzipError && await waitUntil(() => env.emitted.length === 3), 'error=' + JSON.stringify(gzipError));
  check('inbound gzip decompressed bytes exact', env.emitted.length === 3 && env.emitted[2].equals(compressedPayload));
  check('emittedBytes updated per unique message', T._emittedBytes === 10 + otherPayload.length + compressed.length, 'value=' + T._emittedBytes);

  const beforeOwn = env.emitted.length;
  sock.onmessage(busMessage('S1', 9, 0, Buffer.from('own sid')));
  await sleep(60);
  check('own sid ignored', env.emitted.length === beforeOwn);

  T.close();
  await sleep(50);
  check('close closes socket', sock.closed === true);
  console.log(failures === 0 ? 'ALL PASS' : failures + ' FAILURES');
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error('FAIL test error :: ' + (e && e.stack ? e.stack : e));
  process.exit(1);
});
