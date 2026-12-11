// Servicio de Calma. TizenBrew lo ejecuta dentro de la tele (Node antiguo: solo ES5).
// Abre apps a través del puente sdb interno de la tele (127.0.0.1:26101), el mismo que usa
// TizenBrew, porque la página de un módulo no tiene la API de Tizen y la API REST de la tele
// rechaza (401) las órdenes que salen de la propia tele.
//
//   GET /ping                 -> { ok, version, tizen }
//   GET /apps                 -> { ok, apps: [{ name, id }] }   (0 applist)
//   GET /launch?id=<appId>    -> { ok, via, out }                (0 was_execute <id>, luego tizen)
//   GET /config[?wake=1|0]    -> { ok, wake }                    abrir Calma al encender la tele
//   GET /close?id=<tienda>&tid=<interno> -> { ok, via, out }     cerrar una app (y comprobarlo)
//   GET /key?k=KEY_POWER      -> { ok, via, out }                tecla del mando (apagar, volumen…)
//
// "Al encender": este servicio sigue vivo con la tele en reposo (inicio rápido). Al despertar,
// el reloj de pared da un salto (Date.now) mientras los temporizadores no avanzaron: entonces
// abre TizenBrew, que a su vez abre Calma si en Ajustes está "Abrir Calma al abrir TizenBrew".
'use strict';

var net = require('net');
var http = require('http');
var url = require('url');
var fs = require('fs');
var tls = require('tls');
var crypto = require('crypto');

var VERSION = '1.3.1';
var PORT = 8093;
var SDB_HOST = '127.0.0.1';
var SDB_PORT = 26101;
var TIZENBREW_APP = 'xvvl3S1bvH.TizenBrewStandalone';
var CONFIG_FILE = (typeof process !== 'undefined' && process.env && process.env.CALMA_CONFIG) || '/home/owner/share/calmaConfig.json';
var WAKE_GAP_MS = 45000;      // reposo mínimo para considerarlo "encender"
var WAKE_DELAY_MS = Number((typeof process !== 'undefined' && process.env && process.env.CALMA_WAKE_DELAY) || 6000);

// TizenBrew no protege su proceso: un error sin capturar aquí lo tumbaría entero.
// Todo lo asíncrono de este servicio pasa por guard(); los errores se ven en Diagnóstico.
var errors = [];
function guard(fn) {
  return function () {
    try { return fn.apply(this, arguments); }
    catch (e) {
      errors.unshift({ at: Date.now(), msg: String((e && (e.stack || e.message)) || e).split('\n').slice(0, 2).join(' | ').slice(0, 200) });
      errors.length = Math.min(errors.length, 5);
    }
  };
}
var TICK_MS = 3000;

function bufFrom(str) {
  // En Node 4 Buffer.from(string) no existe (hereda Uint8Array.from y daría ceros).
  if (typeof Buffer.from === 'function' && Buffer.from !== Uint8Array.from) return Buffer.from(str, 'utf8');
  return new Buffer(str, 'utf8');
}
function bufAlloc(n) {
  if (typeof Buffer.alloc === 'function') return Buffer.alloc(n);
  var b = new Buffer(n); b.fill(0); return b;
}

var CMD = {};
'SYNC OPEN CNXN AUTH OKAY CLSE WRTE'.split(' ').forEach(function (c) { CMD[c] = bufFrom(c).readUInt32LE(0); });

function packet(cmd, arg0, arg1, data) {
  var payload = data ? (typeof data === 'string' ? bufFrom(data + '\u0000') : data) : null;
  var len = payload ? payload.length : 0;
  var head = bufAlloc(24);
  var sum = 0;
  for (var i = 0; i < len; i++) sum = (sum + payload[i]) >>> 0;
  head.writeUInt32LE(cmd, 0);
  head.writeUInt32LE(arg0 >>> 0, 4);
  head.writeUInt32LE(arg1 >>> 0, 8);
  head.writeUInt32LE(len, 12);
  head.writeUInt32LE(sum, 16);
  head.writeUInt32LE((cmd ^ 0xFFFFFFFF) >>> 0, 20);
  return payload ? Buffer.concat([head, payload]) : head;
}

// Ejecuta "shell:<cmd>" en el sdbd de la tele y devuelve todo lo que escribe.
function sdbShell(cmd, timeoutMs, done) {
  var localId = 1, remoteId = 0, out = [], finished = false, pending = bufAlloc(0);
  var sock = net.connect(SDB_PORT, SDB_HOST);
  var timer = setTimeout(guard(function () { finish(out.length ? null : 'timeout'); }), timeoutMs || 8000);

  function finish(err) {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    try { sock.end(); } catch (e) { /* nada */ }
    guard(done)(err, Buffer.concat(out).toString('utf8'));
  }

  sock.on('connect', guard(function () { sock.write(packet(CMD.CNXN, 0x01000000, 4096, 'host::')); }));
  sock.on('error', guard(function (e) { finish('sdb: ' + (e.code || e.message)); }));
  sock.on('close', guard(function () { finish(null); }));
  sock.on('data', guard(function (chunk) {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= 24) {
      var cmdId = pending.readUInt32LE(0);
      var a0 = pending.readUInt32LE(4);
      var len = pending.readUInt32LE(12);
      if (pending.length < 24 + len) break;
      var data = pending.slice(24, 24 + len);
      pending = pending.slice(24 + len);
      if (cmdId === CMD.CNXN) sock.write(packet(CMD.OPEN, localId, 0, 'shell:' + cmd));
      else if (cmdId === CMD.OKAY) remoteId = a0;
      else if (cmdId === CMD.WRTE) { out.push(data); remoteId = a0; sock.write(packet(CMD.OKAY, localId, remoteId)); }
      else if (cmdId === CMD.CLSE) { finish(null); return; }
      else if (cmdId === CMD.AUTH) { finish('sdb pide autorización (¿Host PC IP distinta de 127.0.0.1?)'); return; }
    }
  }));
}

var appsCache = null, appsAt = 0;
function listApps(done) {
  if (appsCache && Date.now() - appsAt < 3600000) return done(null, appsCache);
  sdbShell('0 applist', 10000, function (err, text) {
    if (err && !text) return done(err);
    var apps = [], re = /'([^']*)'\s+'([^']+)'/g, m;
    while ((m = re.exec(text))) if (m[2] !== 'AppID') apps.push({ name: m[1], id: m[2] });
    if (apps.length) { appsCache = apps; appsAt = Date.now(); }
    done(apps.length ? null : (err || 'lista vacía'), apps);
  });
}

function launchApp(id, done) {
  sdbShell('0 was_execute ' + id, 15000, function (err, text) {
    if (/launched/i.test(text || '')) return done({ ok: true, via: 'sdb', out: text.trim() });
    var sdbOut = (text || '').trim() || err || 'sin respuesta';
    if (typeof tizen !== 'undefined' && tizen.application && tizen.application.launch) {
      var answered = false;
      var t = setTimeout(guard(function () { if (!answered) { answered = true; done({ ok: false, via: 'tizen', out: 'sdb: ' + sdbOut + ' · tizen: sin respuesta' }); } }), 4000);
      try {
        tizen.application.launch(id,
          function () { if (answered) return; answered = true; clearTimeout(t); done({ ok: true, via: 'tizen', out: 'sdb: ' + sdbOut }); },
          function (e) { if (answered) return; answered = true; clearTimeout(t); done({ ok: false, via: 'tizen', out: 'sdb: ' + sdbOut + ' · tizen: ' + (e && (e.name || e.message)) }); });
      } catch (e) {
        if (!answered) { answered = true; clearTimeout(t); done({ ok: false, via: 'tizen', out: 'sdb: ' + sdbOut + ' · tizen: ' + (e.name || e.message) }); }
      }
      return;
    }
    done({ ok: false, via: 'sdb', out: sdbOut });
  });
}

// ---------- Configuración persistente ----------
var config = { wake: false, token: '' };
try { var saved = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); if (saved && typeof saved === 'object') { config.wake = !!saved.wake; config.token = String(saved.token || ''); } } catch (e) { /* primera vez */ }
function saveConfig() { try { fs.writeFileSync(CONFIG_FILE, JSON.stringify(config)); } catch (e) { /* sin disco: solo en memoria */ } }

// ---------- Abrir Calma al encender la tele ----------
var wakes = [];               // últimos despertares detectados (para Diagnóstico)
var lastWakeAt = 0;
var powerApi = (typeof tizen !== 'undefined' && tizen.power && typeof tizen.power.setScreenStateChangeListener === 'function');

function onWake(how) {
  var now = Date.now();
  if (now - lastWakeAt < 20000) return;   // dos señales del mismo encendido
  lastWakeAt = now;
  var entry = { at: now, how: how, result: config.wake ? 'abriendo' : 'desactivado' };
  wakes.unshift(entry); wakes.length = Math.min(wakes.length, 5);
  if (!config.wake) return;
  entry.result = 'comprobando';
  // Esperar a que la tele termine de encenderse (y a que "abrir la última app" haga lo suyo).
  // Si TizenBrew u otra app ya está en pantalla, no tocar nada: relanzar TizenBrew mientras
  // se reinicia en modo depuración lo deja colgado.
  setTimeout(guard(function () {
    foregroundApp(function (err, name) {
      if (err) { entry.result = 'no lo abro: ' + err; return; }
      if (name) { entry.result = 'no lo abro: en pantalla ' + name; return; }
      launchApp(TIZENBREW_APP, function (r) { entry.result = r.ok ? 'abierto (' + r.via + ')' : 'falló: ' + r.out; });
    });
  }), WAKE_DELAY_MS);
}

// ¿Qué app está en pantalla? (TizenBrew o alguna de las instaladas). err si no se puede saber.
function foregroundApp(done) {
  tvApi('GET', TIZENBREW_APP, function (err, status, body) {
    var tb = null;
    try { tb = JSON.parse(body); } catch (e) { tb = null; }
    if (err || status !== 200 || !tb) return done('no puedo consultar la tele (' + (err || status) + ')');
    if (tb.visible) return done(null, 'TizenBrew');
    listApps(function (e2, apps) {
      var ids = (apps || []).map(function (a) { return a; }).filter(function (a) {
        return a.id !== TIZENBREW_APP && !/service|widget|agent|provider/i.test(a.id);
      });
      var pending = ids.length, found = null;
      if (!pending) return done(null, null);
      ids.forEach(function (a) {
        tvApi('GET', a.id, function (e3, st, b) {
          try { if (!e3 && st === 200 && JSON.parse(b).visible && !found) found = a.name; } catch (e) { /* nada */ }
          if (--pending === 0) done(null, found);
        });
      });
    });
  });
}

var lastTick = Date.now();
setInterval(guard(function () {
  var now = Date.now();
  if (now - lastTick > WAKE_GAP_MS) onWake('reloj');
  lastTick = now;
}), TICK_MS);

if (powerApi) {
  try {
    tizen.power.setScreenStateChangeListener(guard(function (prev, cur) {
      if (cur === 'SCREEN_NORMAL' && prev === 'SCREEN_OFF') onWake('pantalla');
    }));
  } catch (e) { powerApi = false; }
}

// ---------- API REST de la tele, desde aquí (Node no manda Origin) ----------
function tvApi(method, id, done) {
  var called = false;
  var once = guard(function (a, b, c) { if (called) return; called = true; done(a, b, c); });
  var req = http.request({ host: '127.0.0.1', port: 8001, method: method, path: '/api/v2/applications/' + encodeURIComponent(id) }, guard(function (res) {
    var body = '';
    res.on('data', guard(function (c) { body += c; }));
    res.on('end', function () { once(null, res.statusCode, body); });
    res.on('aborted', function () { once('cortado'); });
  }));
  req.on('error', function (e) { once(e.code || e.message); });
  req.setTimeout(4000, function () { once('timeout'); try { req.abort(); } catch (e) { /* nada */ } });
  req.end();
}
function isRunning(id, done) {
  tvApi('GET', id, function (err, status, body) {
    if (err || status !== 200) return done(null);
    try { done(!!JSON.parse(body).running); } catch (e) { done(null); }
  });
}
function waitClosed(id, ms, done) {
  var t0 = Date.now();
  (function poll() {
    isRunning(id, function (r) {
      if (r === false) return done(true);
      if (Date.now() - t0 > ms) return done(false);
      setTimeout(guard(poll), 400);
    });
  })();
}

// Cerrar una app: API REST (DELETE) y, si sigue abierta, las órdenes de sdb conocidas.
function closeApp(id, tid, done) {
  var tried = [];
  var steps = [
    function (next) { tvApi('DELETE', id, function (err, status) { tried.push('API ' + (err || status)); next(); }); },
    function (next) { if (!tid) return next(); sdbShell('0 was_kill ' + tid, 6000, function (err, t) { tried.push('was_kill: ' + (String(t || err || '').trim().slice(0, 60) || 'nada')); next(); }); },
    function (next) { if (!tid) return next(); sdbShell('0 kill ' + tid.split('.')[0], 6000, function (err, t) { tried.push('kill: ' + (String(t || err || '').trim().slice(0, 60) || 'nada')); next(); }); }
  ];
  var i = 0;
  (function nextStep() {
    if (i >= steps.length) return done({ ok: false, via: '', out: tried.join(' · ') });
    var via = ['api', 'was_kill', 'kill'][i];
    steps[i++](function () {
      waitClosed(id, 2500, function (closed) {
        if (closed) return done({ ok: true, via: via, out: tried.join(' · ') });
        nextStep();
      });
    });
  })();
}

// ---------- Teclas del mando: canal samsung.remote.control (websocket mínimo, sin librerías) ----------
function wsKey(port, secure, key, done) {
  var finished = false, buf = bufAlloc(0), upgraded = false, sock;
  var name = bufFrom('Calma').toString('base64');
  var path = '/api/v2/channels/samsung.remote.control?name=' + encodeURIComponent(name) + (config.token ? '&token=' + encodeURIComponent(config.token) : '');
  var timer = setTimeout(guard(function () { finish('sin respuesta (¿pide permiso en pantalla?)'); }), 9000);
  function finish(err) {
    if (finished) return;
    finished = true; clearTimeout(timer);
    try { sock.end(); } catch (e) { /* nada */ }
    guard(done)(err);
  }
  function frame(text) {
    var payload = bufFrom(text), len = payload.length, head;
    if (len < 126) { head = bufAlloc(2); head[1] = 0x80 | len; }
    else { head = bufAlloc(4); head[1] = 0x80 | 126; head.writeUInt16BE(len, 2); }
    head[0] = 0x81;
    var mask = crypto.randomBytes(4);
    for (var i = 0; i < len; i++) payload[i] = payload[i] ^ mask[i % 4];
    return Buffer.concat([head, mask, payload]);
  }
  function onMessage(text) {
    var d = null;
    try { d = JSON.parse(text); } catch (e) { return; }
    if (d.event === 'ms.channel.connect') {
      if (d.data && d.data.token && d.data.token !== config.token) { config.token = String(d.data.token); saveConfig(); }
      sock.write(frame(JSON.stringify({ method: 'ms.remote.control', params: { Cmd: 'Click', DataOfCmd: key, Option: 'false', TypeOfRemote: 'SendRemoteKey' } })));
      setTimeout(guard(function () { finish(null); }), 400);
    } else if (d.event === 'ms.channel.unauthorized') finish('la tele no lo autorizó');
    else if (d.event === 'ms.channel.timeOut') finish('no se aceptó a tiempo');
  }
  sock = secure ? tls.connect({ host: '127.0.0.1', port: port, rejectUnauthorized: false }) : net.connect(port, '127.0.0.1');
  sock.on(secure ? 'secureConnect' : 'connect', guard(function () {
    sock.write('GET ' + path + ' HTTP/1.1\r\nHost: 127.0.0.1:' + port + '\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
      'Sec-WebSocket-Key: ' + crypto.randomBytes(16).toString('base64') + '\r\nSec-WebSocket-Version: 13\r\n\r\n');
  }));
  sock.on('error', guard(function (e) { finish(e.code || e.message); }));
  sock.on('close', guard(function () { finish('cerrado'); }));
  sock.on('data', guard(function (chunk) {
    buf = Buffer.concat([buf, chunk]);
    if (!upgraded) {
      var end = buf.toString('binary').indexOf('\r\n\r\n');
      if (end === -1) return;
      var head = buf.slice(0, end).toString('binary');
      if (!/^HTTP\/1\.1 101/.test(head)) return finish(head.split('\r\n')[0] || 'sin websocket');
      upgraded = true; buf = buf.slice(end + 4);
    }
    while (buf.length >= 2) {
      var len = buf[1] & 0x7f, off = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (buf.length < 10) return; len = buf.readUInt32BE(6); off = 10; }
      if (buf.length < off + len) return;
      var op = buf[0] & 0x0f, data = buf.slice(off, off + len);
      buf = buf.slice(off + len);
      if (op === 1) onMessage(data.toString('utf8'));
      else if (op === 8) return finish('cerrado por la tele');
    }
  }));
}
function sendKey(key, done) {
  wsKey(8001, false, key, function (err1) {
    if (!err1) return done({ ok: true, via: 'ws 8001', out: '' });
    wsKey(8002, true, key, function (err2) {
      if (!err2) return done({ ok: true, via: 'wss 8002', out: '8001: ' + err1 });
      done({ ok: false, via: '', out: '8001: ' + err1 + ' · 8002: ' + err2 });
    });
  });
}

function send(res, obj) {
  if (res.headersSent || res.finished) return;
  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
  res.end(JSON.stringify(obj));
}

var server = http.createServer(guard(function (req, res) {
  var q = url.parse(req.url, true);
  if (q.pathname === '/ping') return send(res, { ok: true, version: VERSION, tizen: typeof tizen !== 'undefined', wake: config.wake, signals: powerApi ? ['reloj', 'pantalla'] : ['reloj'], wakes: wakes, errors: errors });
  if (q.pathname === '/config') {
    if (q.query.wake === '1' || q.query.wake === '0') { config.wake = q.query.wake === '1'; saveConfig(); }
    return send(res, { ok: true, wake: config.wake });
  }
  if (q.pathname === '/apps') return listApps(function (err, apps) { send(res, { ok: !err, error: err || null, apps: apps || [] }); });
  if (q.pathname === '/launch') {
    var id = String(q.query.id || '');
    if (!/^[A-Za-z0-9._-]+$/.test(id)) return send(res, { ok: false, out: 'id no válido' });
    return launchApp(id, function (r) { send(res, r); });
  }
  if (q.pathname === '/close') {
    var cid = String(q.query.id || ''), ctid = String(q.query.tid || '');
    if (!/^[A-Za-z0-9._-]+$/.test(cid) || (ctid && !/^[A-Za-z0-9._-]+$/.test(ctid))) return send(res, { ok: false, out: 'id no válido' });
    return closeApp(cid, ctid, function (r) { send(res, r); });
  }
  if (q.pathname === '/key') {
    var k = String(q.query.k || '');
    if (['KEY_POWER', 'KEY_MUTE', 'KEY_VOLUP', 'KEY_VOLDOWN'].indexOf(k) === -1) return send(res, { ok: false, out: 'tecla no permitida' });
    return sendKey(k, function (r) { send(res, r); });
  }
  res.writeHead(404, { 'Access-Control-Allow-Origin': '*' });
  res.end();
}));
server.on('error', guard(function (e) {
  // Si ya hay un servicio de Calma escuchando (TizenBrew lo relanzó), no pasa nada.
  if (typeof console !== 'undefined') console.log('Calma service: ' + (e.code || e.message));
}));
server.listen(PORT, '127.0.0.1');

// Para las pruebas en el portátil (en la tele nadie lo usa).
if (typeof module !== 'undefined' && module.exports) module.exports = { simulateWake: function () { lastWakeAt = 0; onWake('prueba'); } };
