// Tele simulada para probar Calma en el PC.
//  - 127.0.0.1:8001  API local de Samsung (/api/v2/applications/<id>), con CORS como la real.
//  - 127.0.0.1:8081  servicio de TizenBrew: proxy /module/<nombre>/<ruta> + websocket.
// Uso: node mock-tv.js   (Ctrl+C para parar)
'use strict';
const http = require('http');
const net = require('net');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const ROOT = path.resolve(__dirname, '..');
const OWN = 'gh/MANDABAL/calma-tv';
const log = [];
const config = { apiDown: false, apiDelay: 0, wsDelay: 0, postFail: [], sdbDown: false, visible: [] };

// Apps "instaladas" (copiadas de lo que respondió la tele real el 2026-12-11).
const INSTALLED = {
  '111299001912': { name: 'YouTube', running: false },
  '3201907018807': { name: 'Netflix', running: true },
  'xvvl3S1bvH.TizenBrewStandalone': { name: 'TizenBrewNextGeneration', running: true },
  '3201910019365': { name: 'Prime Video', running: false },
  '3201901017640': { name: 'Disney+', running: false },
  '3201601007230': { name: 'HBO Max', running: false },
  '3201807016597': { name: 'Apple TV', running: false },
  'IkWsFHtOY9.Stremio': { name: 'Stremio', running: false },
  '3201512006963': { name: 'Plex', running: false },
  '3201808016802': { name: 'Pluto TV', running: false },
  '3201606009684': { name: 'Spotify - Música y podcasts', running: false },
  'GHI3a0zMSx.XboxGamePass': { name: 'Xbox', running: false },
  // Trampa: id del catálogo (DAZN) que aquí es otra app. Calma NO debe mostrar "DAZN".
  '3201806016381': { name: 'Gallery', running: false }
};

const MODULES = [
  { fullName: 'npm/@foxreis/tizentube', appName: 'TizenTube', version: '1.15.2', name: '@foxreis/tizentube',
    appPath: 'https://youtube.com/tv?additionalDataUrl=http%3A%2F%2Flocalhost%3A8085%2Fdial%2Fapps%2FYouTube',
    keys: ['MediaPlayPause'], moduleType: 'npm', packageType: 'mods',
    description: 'TizenTube is an ad-free and sponsor-free solution.', serviceFile: 'dist/service.js', mainFile: 'dist/userScript.js' },
  { fullName: OWN, appName: 'Calma', version: '1.0.0', name: 'MANDABAL/calma-tv',
    appPath: 'http://127.0.0.1:8081/module/' + encodeURIComponent(OWN) + '/app/index.html',
    keys: [], moduleType: 'gh', packageType: 'app', description: 'Inicio limpio', serviceFile: 'service/service.js' },
  { fullName: 'npm/no-existe', appName: 'Unknown Module', name: 'no-existe', appPath: '', keys: [], moduleType: 'npm', packageType: 'app' }
];

const TYPES = { html: 'text/html; charset=utf-8', js: 'application/javascript', json: 'application/json', css: 'text/css' };

// ---- 8081: TizenBrew ----
const tb = http.createServer((req, res) => {
  if (req.url === '/__log') {
    res.setHeader('content-type', 'application/json');
    return res.end(JSON.stringify(log));
  }
  if (req.url === '/__reset' && req.method === 'POST') {
    let body = '';
    req.on('data', c => (body += c));
    return req.on('end', () => {
      log.length = 0;
      Object.assign(config, { apiDown: false, apiDelay: 0, wsDelay: 0, postFail: [], sdbDown: false, visible: [] }, body ? JSON.parse(body) : {});
      res.end('ok');
    });
  }
  const m = req.url.match(/^\/module\/([^/]+)\/(.+?)(\?.*)?$/);
  if (m) {
    const file = path.join(ROOT, decodeURIComponent(m[2]));
    if (!file.startsWith(ROOT) || !fs.existsSync(file)) { res.statusCode = 404; return res.end('not found'); }
    res.setHeader('content-type', TYPES[path.extname(file).slice(1)] || 'application/octet-stream');
    return fs.createReadStream(file).pipe(res);
  }
  res.end('127.0.0.1');
});
const wss = new WebSocketServer({ server: tb });
wss.on('connection', ws => {
  ws.on('message', raw => {
    let msg;
    try { msg = JSON.parse(raw); } catch (e) { return; }
    log.push({ ws: msg.type, payload: msg.payload });
    if (msg.type === 4) setTimeout(() => ws.send(JSON.stringify({ type: 4, payload: MODULES })), config.wsDelay);
  });
});
tb.listen(8081, '127.0.0.1');

// ---- 8001: API de la tele ----
const api = http.createServer((req, res) => setTimeout(() => handleApi(req, res), config.apiDelay));
function handleApi(req, res) {
  if (config.apiDown) return req.socket.destroy();
  if (req.headers.origin) res.setHeader('access-control-allow-origin', req.headers.origin);
  res.setHeader('access-control-allow-headers', 'content-type');
  if (req.method === 'OPTIONS') return res.end();
  const m = req.url.match(/^\/api\/v2\/applications\/([^/?]+)/);
  if (!m) { res.setHeader('content-type', 'application/json'); return res.end('{"device":{"developerIP":"127.0.0.1","developerMode":"1"}}'); }
  const id = decodeURIComponent(m[1]);
  // La API real acepta también el id interno de Tizen.
  const ALIAS = { 'RN1MCdNq8t.Netflix': '3201907018807', 'rJeHak5zRg.Spotify': '3201606009684' };
  const app = INSTALLED[id] || INSTALLED[ALIAS[id]];
  if (req.method === 'POST') {
    log.push({ api: 'launch', id });
    if (config.postFail.indexOf(id) !== -1) { res.statusCode = 500; return res.end('{"code":500}'); }
    res.statusCode = app ? 200 : 404; return res.end(app ? 'true' : '');
  }
  if (!app) { res.statusCode = 404; return res.end('{"code":404}'); }
  if (req.method === 'DELETE') { log.push({ api: 'close', id }); app.running = false; return res.end('true'); }
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.end(JSON.stringify({ id, name: app.name, running: app.running, version: '1.0', visible: config.visible.indexOf(id) !== -1 }));
}
// Canal del mando (samsung.remote.control) en el mismo puerto, como la tele real.
const remote = new WebSocketServer({ noServer: true });
api.on('upgrade', (req, socket, head) => {
  if (!/^\/api\/v2\/channels\/samsung\.remote\.control/.test(req.url)) return socket.destroy();
  remote.handleUpgrade(req, socket, head, ws => {
    const token = new URL(req.url, 'http://x').searchParams.get('token') || '';
    log.push({ remote: 'connect', token });
    ws.send(JSON.stringify({ event: 'ms.channel.connect', data: { token: '4242', clients: [] } }));
    ws.on('message', raw => {
      let msg; try { msg = JSON.parse(raw); } catch (e) { return; }
      if (msg.params) log.push({ key: msg.params.DataOfCmd });
    });
  });
});
api.listen(8001, '127.0.0.1');

// ---- 26101: sdbd de la tele (protocolo ADB/SDB, lado dispositivo) ----
// Ids internos inventados pero con el formato real (paquete.App).
const APPLIST = [
  ['Netflix', 'RN1MCdNq8t.Netflix'], ['Prime Video', 'evKhCgZelL.AmazonIgnitionLauncher2'],
  ['Disney+', 'MCmYXNxgcu.DisneyPlus'], ['HBO Max', 'cj37Ni3qXM.HBONow'], ['Apple TV', 'AQKO41xyKP.AppleTV'],
  ['StremioService', 'IkWsFHtOY9.StremioService'], ['Stremio', 'IkWsFHtOY9.Stremio'], ['Plex', 'kIciSQlYEM.plex'],
  ['Pluto TV', 'SAH8pdL0tF.PlutoTV'], ['Spotify - Música y podcasts', 'rJeHak5zRg.Spotify'],
  ['Xbox', 'GHI3a0zMSx.XboxGamePass'], ['YouTube', '9Ur5IzDKqV.TizenYouTube'],
  ['TizenBrewNextGeneration', 'xvvl3S1bvH.TizenBrewStandalone']
];
const CMDS = {};
'SYNC OPEN CNXN AUTH OKAY CLSE WRTE'.split(' ').forEach(c => { CMDS[c] = Buffer.from(c).readUInt32LE(0); });
function pkt(cmd, a0, a1, data) {
  const payload = data ? Buffer.from(data) : Buffer.alloc(0);
  const h = Buffer.alloc(24);
  let sum = 0; for (const b of payload) sum = (sum + b) >>> 0;
  h.writeUInt32LE(cmd, 0); h.writeUInt32LE(a0, 4); h.writeUInt32LE(a1, 8);
  h.writeUInt32LE(payload.length, 12); h.writeUInt32LE(sum, 16); h.writeUInt32LE((cmd ^ 0xFFFFFFFF) >>> 0, 20);
  return Buffer.concat([h, payload]);
}
function shellOutput(cmd) {
  if (cmd === '0 applist') {
    return "\tApplication List for user 5001\n\tUser's Application \n\t Name \t AppID \n\t=================================================\n" +
      APPLIST.map(a => "\t'" + a[0] + "'\t '" + a[1] + "'\n").join('');
  }
  const m = cmd.match(/^0 was_execute (\S+)$/);
  if (m) {
    const known = APPLIST.some(a => a[1] === m[1]);
    const pkg = m[1].split('.')[0];
    return known ? 'app_id[' + pkg + '] launch start\napp_id[' + pkg + '] launched\nspend time for wascmd is [900]ms\n'
                 : 'app_id[' + m[1] + '] launch failed : not installed\nspend time for wascmd is [40]ms\n';
  }
  return 'unknown command\n';
}
net.createServer(sock => {
  if (config.sdbDown) return sock.destroy();
  let pending = Buffer.alloc(0);
  sock.on('error', () => {});
  sock.on('data', chunk => {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= 24) {
      const cmd = pending.readUInt32LE(0), a0 = pending.readUInt32LE(4), len = pending.readUInt32LE(12);
      if (pending.length < 24 + len) break;
      const data = pending.slice(24, 24 + len).toString('utf8').replace(/\0$/, '');
      pending = pending.slice(24 + len);
      if (cmd === CMDS.CNXN) sock.write(pkt(CMDS.CNXN, 0x01000000, 4096, 'device::\0'));
      else if (cmd === CMDS.OPEN) {
        const shell = data.replace(/^shell:/, '');
        log.push({ sdb: shell });
        const remote = 77;
        sock.write(pkt(CMDS.OKAY, remote, a0));
        sock.write(pkt(CMDS.WRTE, remote, a0, shellOutput(shell)));
        setTimeout(() => { if (!sock.destroyed) sock.write(pkt(CMDS.CLSE, remote, a0)); }, 30);
      }
    }
  });
}).listen(26101, '127.0.0.1');

// ---- El servicio de Calma, tal cual se ejecuta en la tele (sin tizen) ----
// Iconos de apps: carpeta falsa con el icono de Netflix (las demás no tienen, para probar el respaldo).
(function () {
  const path = require('path'), fs = require('fs'), os = require('os');
  const root = path.join(os.tmpdir(), 'calma-mock-apps-' + process.pid);
  fs.mkdirSync(path.join(root, 'RN1MCdNq8t', 'res', 'wgt'), { recursive: true });
  fs.copyFileSync(path.join(__dirname, 'fixtures', 'icon.png'), path.join(root, 'RN1MCdNq8t', 'res', 'wgt', 'icon.png'));
  process.env.CALMA_APPS_ROOT = root;
})();
process.env.CALMA_CONFIG = require('path').join(require('os').tmpdir(), 'calma-mock-config-' + process.pid + '.json');
require('../service/service.js');

console.log('Tele simulada lista: http://127.0.0.1:8081/module/' + encodeURIComponent(OWN) + '/app/index.html');
