// Servicio de Calma. TizenBrew lo ejecuta dentro de la tele (Node antiguo: solo ES5).
// Abre apps a través del puente sdb interno de la tele (127.0.0.1:26101), el mismo que usa
// TizenBrew, porque la página de un módulo no tiene la API de Tizen y la API REST de la tele
// rechaza (401) las órdenes que salen de la propia tele.
//
//   GET /ping                 -> { ok, version, tizen }
//   GET /apps                 -> { ok, apps: [{ name, id }] }   (0 applist)
//   GET /launch?id=<appId>    -> { ok, via, out }                (0 was_execute <id>, luego tizen)
'use strict';

var net = require('net');
var http = require('http');
var url = require('url');

var VERSION = '1.1.0';
var PORT = 8093;
var SDB_HOST = '127.0.0.1';
var SDB_PORT = 26101;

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
  var timer = setTimeout(function () { finish(out.length ? null : 'timeout'); }, timeoutMs || 8000);

  function finish(err) {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    try { sock.end(); } catch (e) { /* nada */ }
    done(err, Buffer.concat(out).toString('utf8'));
  }

  sock.on('connect', function () { sock.write(packet(CMD.CNXN, 0x01000000, 4096, 'host::')); });
  sock.on('error', function (e) { finish('sdb: ' + (e.code || e.message)); });
  sock.on('close', function () { finish(null); });
  sock.on('data', function (chunk) {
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
  });
}

var appsCache = null, appsAt = 0;
function listApps(done) {
  if (appsCache && Date.now() - appsAt < 60000) return done(null, appsCache);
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
      var t = setTimeout(function () { if (!answered) { answered = true; done({ ok: false, via: 'tizen', out: 'sdb: ' + sdbOut + ' · tizen: sin respuesta' }); } }, 4000);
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

function send(res, obj) {
  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
  res.end(JSON.stringify(obj));
}

var server = http.createServer(function (req, res) {
  var q = url.parse(req.url, true);
  if (q.pathname === '/ping') return send(res, { ok: true, version: VERSION, tizen: typeof tizen !== 'undefined' });
  if (q.pathname === '/apps') return listApps(function (err, apps) { send(res, { ok: !err, error: err || null, apps: apps || [] }); });
  if (q.pathname === '/launch') {
    var id = String(q.query.id || '');
    if (!/^[A-Za-z0-9._-]+$/.test(id)) return send(res, { ok: false, out: 'id no válido' });
    return launchApp(id, function (r) { send(res, r); });
  }
  res.writeHead(404, { 'Access-Control-Allow-Origin': '*' });
  res.end();
});
server.on('error', function (e) {
  // Si ya hay un servicio de Calma escuchando (TizenBrew lo relanzó), no pasa nada.
  if (typeof console !== 'undefined') console.log('Calma service: ' + (e.code || e.message));
});
server.listen(PORT, '127.0.0.1');
