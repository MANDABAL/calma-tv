// Prueba de Calma contra la tele simulada (mock-tv.js debe estar corriendo).
// Uso: node test.js [carpeta-capturas]
'use strict';
const { chromium } = require('playwright-core');
const fs = require('fs');
const path = require('path');
const acorn = require('acorn');

const OWN = 'gh/MANDABAL/calma-tv';
const URL = 'http://127.0.0.1:8081/module/' + encodeURIComponent(OWN) + '/app/index.html';
const SHOTS = process.argv[2] || path.join(__dirname, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + JSON.stringify(extra) : '')); }
}

async function mock(pathname, body) {
  const res = await fetch('http://127.0.0.1:8081' + pathname, body !== undefined ? { method: 'POST', body: JSON.stringify(body) } : undefined);
  return pathname === '/__log' ? res.json() : res.text();
}

// 1) Compatibilidad con el Chromium de Tizen 6 (ES2019, sin CSS moderno)
function staticChecks() {
  console.log('Compatibilidad Tizen 6:');
  const html = fs.readFileSync(path.join(__dirname, '..', 'app', 'index.html'), 'utf8');
  const js = html.split('<script>')[1].split('</script>')[0];
  const css = html.split('<style>')[1].split('</style>')[0];
  let parsed = true, err = '';
  try { acorn.parse(js, { ecmaVersion: 2019, sourceType: 'script' }); } catch (e) { parsed = false; err = e.message; }
  check('el JavaScript se analiza como ES2019', parsed, err);
  check('sin replaceAll / Object.hasOwn / .at()', !/\.replaceAll\(|Object\.hasOwn|\.at\(/.test(js));
  check('sin CSS clamp/min/max/aspect-ratio/inset', !/clamp\(|aspect-ratio|\binset\s*:|:\s*(min|max)\(/.test(css));
  const flexGap = /display:flex[^}]*\bgap:/.test(css);
  check('sin gap en flex', !flexGap);
}

(async () => {
  staticChecks();
  await mock('/__reset', {});

  const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  await ctx.addInitScript(() => {
    window.__launched = [];
    window.tizen = {
      application: { launch: (id, ok, err) => { window.__launched.push(id); if (/^\d+$/.test(id)) return; if (id === 'RN1MCdNq8t.Netflix') return err && err({ name: 'NotFoundError' }); if (ok) ok(); } },
      tvinputdevice: { registerKey() {} }
    };
  });
  await ctx.route('https://youtube.com/**', r => r.fulfill({ status: 200, contentType: 'text/html', body: '<html><body>YOUTUBE TV SIMULADO</body></html>' }));
  // Las fotos de fondo vienen de jsDelivr: en la prueba (sin internet) se sirven desde app/bg.
  await ctx.route(/cdn\.jsdelivr\.net\/.*\/app\/bg\//, route => {
    const f = require('path').join(__dirname, '..', 'app', 'bg', route.request().url().split('/app/bg/')[1]);
    if (require('fs').existsSync(f)) route.fulfill({ path: f, contentType: 'image/jpeg' }); else route.fulfill({ status: 404, body: '' });
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  // Los 404 son esperados: así responde la API de la tele para apps NO instaladas.
  page.on('console', m => { if (m.type() === 'error' && !/status of (404|500)/.test(m.text())) errors.push(m.text()); });

  const key = async (k, times) => { for (let i = 0; i < (times || 1); i++) { await page.keyboard.press(k); await page.waitForTimeout(60); } };
  const title = () => page.textContent('#ftitle');
  const shown = () => page.evaluate(() => window.__calma.shown());
  const longPress = async () => {
    await page.keyboard.down('Enter');
    for (let i = 0; i < 3; i++) { await page.waitForTimeout(120); await page.keyboard.down('Enter'); }
    await page.waitForTimeout(500); await page.keyboard.up('Enter'); await page.waitForTimeout(150);
  };
  const menuText = () => page.$$eval('#menu .mi', els => els.map(e => e.textContent));
  const shot = async name => { await page.waitForTimeout(450); await page.screenshot({ path: path.join(SHOTS, name) }); };

  console.log('Inicio:');
  await page.goto(URL);
  await page.waitForSelector('#stage.ready', { timeout: 8000 });
  await page.waitForFunction(() => window.__calma.shown().some(k => k.indexOf('mod:') === 0), null, { timeout: 5000 });
  let s = await shown();
  check('YouTube sin anuncios (TizenTube) va primero', s[0] === 'mod:npm/@foxreis/tizentube', s[0]);
  check('11 apps visibles', s.length === 11, s.length);
  check('YouTube con anuncios oculto por defecto', s.indexOf('app:111299001912') === -1);
  check('no muestra "DAZN" falso (id que es otra app)', s.indexOf('app:3201806016381') === -1);
  check('no se muestra a sí mismo ni módulos rotos', !s.some(k => k.indexOf('calma') !== -1 || k.indexOf('no-existe') !== -1));
  check('Netflix marcada como abierta', await page.$eval('[data-key="app:3201907018807"]', el => el.className.indexOf('running') !== -1));
  check('título inicial es YouTube', (await title()) === 'YouTube');
  check('reloj pintado', /^\d\d:\d\d$/.test(await page.textContent('#time')));
  await shot('01-inicio.png');

  console.log('Servicio de Calma:');
  await page.waitForFunction(() => window.__calma.svc().apps, null, { timeout: 6000 }).catch(() => {});
  const svcState = await page.evaluate(() => window.__calma.svc());
  check('el servicio responde y lista las apps de la tele', svcState.ok && svcState.apps && svcState.apps.length === 13, svcState);

  console.log('Navegar y abrir app nativa:');
  await key('ArrowRight');
  check('foco en Netflix', (await title()) === 'Netflix');
  await key('Enter');
  check('aviso "Abriendo Netflix…"', (await page.textContent('#toast')).indexOf('Abriendo Netflix') !== -1);
  await page.waitForTimeout(400);
  let launchLog = await mock('/__log');
  check('abre Netflix por el servicio con su id interno real', launchLog.some(e => e.sdb === '0 was_execute RN1MCdNq8t.Netflix'), launchLog.filter(e => e.sdb));
  check('sin pasar por la API REST (que en la tele da 401)', !launchLog.some(e => e.api === 'launch'));
  check('ni por tizen', (await page.evaluate(() => window.__launched)).length === 0);
  check('sin aviso de error', (await page.textContent('#toast')).indexOf('No se pudo') === -1);

  console.log('Sin servicio: API REST de la tele:');
  await mock('/__reset', { sdbDown: true });
  await key('Enter');
  await page.waitForTimeout(600);
  launchLog = await mock('/__log');
  check('si el servicio no puede, abre por la API REST', launchLog.some(e => e.api === 'launch' && e.id === '3201907018807'));
  check('y sin aviso de error', (await page.textContent('#toast')).indexOf('No se pudo') === -1);

  console.log('Plan B cuando la API falla:');
  await mock('/__reset', { postFail: ['3201606009684', '3201907018807'], sdbDown: true });
  await page.evaluate(() => { window.__launched = []; });
  await key('ArrowRight', 3); await key('ArrowDown'); // fila 2, col 4 = Spotify
  check('foco en Spotify', (await title()) === 'Spotify');
  await key('Enter');
  await page.waitForFunction(() => window.__launched.length > 0, null, { timeout: 4000 }).catch(() => {});
  check('Spotify: usa el id interno de Tizen', (await page.evaluate(() => window.__launched))[0] === 'rJeHak5zRg.Spotify', await page.evaluate(() => window.__launched));
  await page.waitForTimeout(300);
  check('Spotify: sin aviso de error', (await page.textContent('#toast')).indexOf('No se pudo') === -1);
  await key('ArrowUp'); await key('ArrowLeft', 3); // vuelve a Netflix (sin id interno)
  check('foco en Netflix otra vez', (await title()) === 'Netflix');
  await key('Enter');
  await page.waitForFunction(() => document.querySelector('#toast').textContent.indexOf('No se pudo') !== -1, null, { timeout: 6000 }).catch(() => {});
  const errToast = await page.textContent('#toast');
  check('si nada funciona, no se queda colgada: avisa con el motivo', errToast.indexOf('No se pudo abrir Netflix') !== -1 && errToast.indexOf('NotFoundError') !== -1 && errToast.indexOf('sin respuesta') !== -1, errToast);
  await mock('/__reset', {});
  await key('ArrowDown');
  check('abajo → Stremio', (await title()) === 'Stremio');
  await key('ArrowDown');
  check('abajo en la última fila incompleta → Xbox', (await title()) === 'Xbox');

  console.log('Barra superior y fondo:');
  await key('ArrowUp', 3);
  check('arriba de la 1ª fila → Recientes (Spotify y Netflix)', (await page.evaluate(() => window.__calma.ui.zone)) === 'recent' &&
    (await page.$$eval('#recent .rc', els => els.map(e => e.textContent).join(','))) === 'Netflix,Spotify');
  await key('ArrowUp');
  check('arriba del todo → barra (Ordenar)', (await title()) === 'Ordenar');
  await shot('02-barra.png');
  await key('ArrowRight'); await key('Enter');
  check('Fondo abre el selector con miniaturas', (await page.evaluate(() => window.__calma.ui.zone)) === 'themes' &&
    (await page.$$eval('#themes .th', els => els.length)) === 13);
  await key('ArrowDown'); await key('ArrowRight', 2); await key('Enter');
  check('elegir un paisaje pone la foto de fondo', await page.$eval('#photo', el => el.className.indexOf('on') !== -1 && el.style.backgroundImage.indexOf('lago.jpg') !== -1));
  check('el paisaje de fondo tiene paneo (Ken Burns)', await page.$eval('#photo', el => el.className.indexOf('anim') !== -1));
  check('y se ve el crédito de la foto', (await page.textContent('#themes .foot')).indexOf('Chensiyuan') !== -1);
  await shot('02b-fondos.png');
  await key('ArrowLeft'); await key('ArrowUp'); await key('Enter');
  check('fondo cambia a Grafito', await page.$eval('.bg-grafito', el => el.className.indexOf('on') !== -1) &&
    await page.$eval('#photo', el => el.className.indexOf('on') === -1));
  check('fondo guardado', (await page.evaluate(() => window.__calma.store().theme)) === 'grafito');
  await key('Escape');
  check('Atrás cierra el selector y vuelve a la barra', (await page.evaluate(() => window.__calma.ui.zone)) === 'bar' && (await title()) === 'Fondo');

  console.log('Logos:');
  check('Netflix usa el icono que la tele tiene de la app', await page.$eval('[data-key="app:3201907018807"] .face', el => el.className.indexOf('haslogo') !== -1));
  check('sin icono en la tele: logo dibujado (Spotify)', await page.$eval('[data-key="app:3201606009684"]', el => !!el.querySelector('.glyph svg') && !el.querySelector('.logo')));
  check('sin logo conocido: el nombre en grande (Prime Video)', await page.$eval('[data-key="app:3201910019365"] .name', el => el.textContent === 'Prime Video'));
  check('servicio: /iconinfo dice de dónde salió', (await (await fetch('http://127.0.0.1:8093/iconinfo?id=RN1MCdNq8t.Netflix')).json()).how === 'carpeta del paquete');

  console.log('Modo ordenar:');
  await key('ArrowLeft'); await key('Enter');
  s = await shown();
  check('en modo ordenar se ven también las ocultas (12)', s.length === 12, s.length);
  check('YouTube con anuncios aparece atenuada', await page.$eval('[data-key="app:111299001912"]', el => el.className.indexOf('off') !== -1));
  await shot('03-ordenar.png');
  // Al subir a la barra el foco pasó por la 1ª fila (índice 0). Ir a YouTube oculto (índice 11).
  check('foco al entrar en ordenar: 1ª app', (await page.evaluate(() => window.__calma.ui.gi)) === 0);
  await key('ArrowDown', 2); await key('ArrowRight');
  check('foco en YouTube oculto', (await page.evaluate(() => window.__calma.shown()[window.__calma.ui.gi])) === 'app:111299001912');
  await key('Enter');
  check('menú de edición abierto', await page.$eval('#menu', el => el.className === 'open'));
  check('opción "Mostrar" para una app oculta', (await page.textContent('#menu')).indexOf('Mostrar') !== -1);
  await shot('04-menu.png');
  await key('ArrowDown'); await key('Enter');
  check('YouTube con anuncios vuelve a ser visible', (await page.evaluate(() => window.__calma.store().hidden)).indexOf('app:111299001912') === -1);
  // Mover Netflix una posición a la derecha
  await key('ArrowUp', 2);
  check('foco en Netflix (modo ordenar, en la rejilla)', (await page.evaluate(() => window.__calma.ui.zone === 'grid' && window.__calma.shown()[window.__calma.ui.gi])) === 'app:3201907018807');
  await key('Enter'); await key('Enter'); // menú → Mover
  check('Netflix levantada', await page.$eval('.tile.picked', el => el.getAttribute('data-key')) === 'app:3201907018807');
  await key('ArrowRight');
  await shot('05-moviendo.png');
  await key('Enter');
  const ord = await page.evaluate(() => window.__calma.order());
  check('Netflix movida a la 3ª posición', ord[2] === 'app:3201907018807', ord.slice(0, 4));
  await key('Escape');
  s = await shown();
  check('al salir: 12 visibles (YouTube incluido)', s.length === 12, s.length);

  console.log('Ajustes y privacidad:');
  await key('2'); // verde
  check('panel de ajustes abierto', await page.$eval('#settings', el => el.className.indexOf('open') !== -1));
  await shot('06-ajustes.png');
  console.log('Sin «abrir al encender» (quitado en 1.3.2):');
  check('ya no está la opción de abrir al encender', (await page.textContent('#settings')).indexOf('encender') === -1);
  const lj = await (await fetch('http://127.0.0.1:8093/launch?id=xvvl3S1bvH.TizenBrewStandalone')).json();
  check('el servicio se niega a abrir TizenBrew', lj.ok === false && /no abre TizenBrew/.test(lj.out), lj);
  let log = await mock('/__log');
  check('… sin tocar sdb', !log.some(e => e.sdb && e.sdb.indexOf('TizenBrew') !== -1));
  check('el servicio no tiene temporizadores de encendido', !/wakes|wake/.test(JSON.stringify(await (await fetch('http://127.0.0.1:8093/ping')).json())));
  await key('Enter');
  await page.waitForTimeout(200);
  log = await mock('/__log');
  const auto = log.filter(e => e.ws === 10).pop();
  check('pide a TizenBrew abrir Calma al arrancar', auto && auto.payload.action === 'autolaunch' && auto.payload.module === OWN, auto);
  check('ajuste reflejado como "Sí"', (await page.textContent('#settings .row.focus')).indexOf('Sí') !== -1);
  await key('Enter');
  log = await mock('/__log');
  const off = log.filter(e => e.ws === 10).pop();
  check('y se puede desactivar (vuelve al menú de TizenBrew)', off && off.payload.module === '', off);
  await key('ArrowDown', 4); await key('Enter');
  check('panel de privacidad abierto', await page.$eval('#privacy', el => el.className.indexOf('open') !== -1));
  await shot('07-privacidad.png');
  await key('Escape');
  check('Atrás vuelve a ajustes', await page.$eval('#privacy', el => el.className.indexOf('open') === -1));
  await key('ArrowDown', 2); await key('Enter');
  const diag = await page.textContent('#privacy');
  check('Diagnóstico: el servicio no ha tenido errores', /Errores del servicio\s*ninguno/.test(diag), diag.slice(0, 600));
  check('panel de Diagnóstico con el último intento', diag.indexOf('Diagnóstico') !== -1 && diag.indexOf('Netflix') !== -1 && diag.indexOf('sin respuesta') !== -1, diag.slice(0, 300));
  check('Diagnóstico muestra el servicio activo', new RegExp('Servicio de Calma\\s*activo ' + require('../package.json').version.replace(/\./g, '\\.') + ' · 13 apps').test(diag), diag.slice(0, 400));
  await shot('08-diagnostico.png');
  await key('Escape');
  await key('Escape');
  check('Atrás cierra ajustes', await page.$eval('#settings', el => el.className.indexOf('open') === -1));

  console.log('Animaciones:');
  check('Animaciones activadas por defecto', (await page.evaluate(() => window.__calma.store().noAnim)) === false);
  // Abrir una app desde la rejilla: sale la transición (la baldosa crece y la pantalla se oscurece).
  await page.evaluate(() => window.__calma.focus('app:3201907018807'));
  await key('Enter');
  check('al abrir una app sale la transición', await page.$eval('#launchfx', el => el.className === 'on'));
  check('la transición muestra la baldosa de esa app', await page.$eval('#lxcard', el => !!el.querySelector('.face')));
  await shot('02c-abrir.png');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  check('al volver de la app el velo se quita', await page.$eval('#launchfx', el => el.className === ''));
  await mock('/__reset', {});

  console.log('Persistencia:');
  for (const [label, cfg] of [['módulos llegan antes que las apps', { apiDelay: 700 }], ['apps llegan antes que los módulos', { wsDelay: 700 }]]) {
    await mock('/__reset', cfg);
    await page.reload();
    await page.waitForSelector('#stage.ready', { timeout: 8000 });
    await page.waitForFunction(() => window.__calma.shown().some(k => k.indexOf('mod:') === 0) && window.__calma.shown().some(k => k.indexOf('app:') === 0), null, { timeout: 8000 });
    await page.waitForTimeout(200);
    const o = await page.evaluate(() => window.__calma.order());
    check('orden guardado tras recargar (' + label + ')', o[0] === 'mod:npm/@foxreis/tizentube' && o[2] === 'app:3201907018807', o.slice(0, 4));
    check('YouTube sigue visible como lo dejaste (' + label + ')', (await shown()).indexOf('app:111299001912') !== -1);
  }
  await mock('/__reset', {});
  console.log('Arranque instantáneo:');
  await mock('/__reset', { apiDelay: 3000, wsDelay: 3000 });
  const t0 = Date.now();
  await page.reload();
  await page.waitForSelector('#stage.ready', { timeout: 8000 });
  const tReady = Date.now() - t0;
  const instant = await page.evaluate(() => window.__calma.shown().length);
  check('con caché se ve al momento aunque la tele tarde 3 s (' + tReady + ' ms)', tReady < 1500 && instant >= 10, { tReady, instant });
  await page.waitForTimeout(3500);
  check('y luego se pone al día sin cambiar el orden', (await page.evaluate(() => window.__calma.order()))[2] === 'app:3201907018807');
  await mock('/__reset', {});
  check('fondo guardado tras recargar', await page.$eval('.bg-grafito', el => el.className.indexOf('on') !== -1));

  console.log('Mantener OK (menú contextual):');
  const PRIME = 'app:3201910019365', DISNEY = 'app:3201901017640';
  await page.evaluate(k => window.__calma.focus(k), PRIME);
  await longPress();
  check('mantener OK abre el menú de la app', await page.$eval('#menu', el => el.className === 'open'));
  check('opciones: Abrir, Mover, Ocultar, Añadir a carpeta…, Cancelar', (await menuText()).join('|') === 'Abrir|Mover|Ocultar|Añadir a carpeta…|Cancelar', await menuText());
  check('no ha abierto Prime Video', !(await mock('/__log')).some(e => e.sdb && e.sdb.indexOf('Amazon') !== -1));

  console.log('Carpetas:');
  await key('ArrowDown', 3); await key('Enter');
  check('submenú de carpetas: Nueva carpeta', (await menuText()).join('|') === 'Nueva carpeta|Volver', await menuText());
  await key('Enter');
  let st = await page.evaluate(() => window.__calma.store());
  let fids = Object.keys(st.folders);
  check('carpeta «Series y pelis» creada con Prime Video', fids.length === 1 && st.folders[fids[0]].name === 'Series y pelis' && st.folders[fids[0]].keys.join() === PRIME, st.folders);
  s = await shown();
  check('la carpeta ocupa el sitio de Prime, que ya no está suelta', s.indexOf('folder:' + fids[0]) !== -1 && s.indexOf(PRIME) === -1, s);
  await page.evaluate(k => window.__calma.focus(k), DISNEY);
  await longPress(); await key('ArrowDown', 3); await key('Enter');
  check('el submenú ofrece la carpeta existente', (await menuText()).join('|') === 'Series y pelis|Nueva carpeta|Volver', await menuText());
  await key('Enter');
  st = await page.evaluate(() => window.__calma.store());
  check('Disney+ añadida a la carpeta', st.folders[fids[0]].keys.join() === PRIME + ',' + DISNEY);
  await page.evaluate(k => window.__calma.focus(k), 'folder:' + fids[0]);
  check('estante: carpeta con 2 apps', (await page.textContent('#fsub')).indexOf('Carpeta · 2 apps') === 0);
  await shot('09-carpeta.png');
  await key('Enter');
  check('OK abre la carpeta', (await page.evaluate(() => window.__calma.ui.folder)) === fids[0] && (await shown()).join() === PRIME + ',' + DISNEY);
  await shot('10-dentro-carpeta.png');
  await key('Escape');
  check('Atrás sale de la carpeta con el foco en ella', (await page.evaluate(() => window.__calma.ui.folder)) === null &&
    (await page.evaluate(() => window.__calma.shown()[window.__calma.ui.gi])) === 'folder:' + fids[0]);
  await longPress();
  check('menú de carpeta', (await menuText()).join('|') === 'Abrir carpeta|Mover|Nombre: Series y pelis|Deshacer carpeta|Cancelar', await menuText());
  await key('ArrowDown', 2); await key('Enter');
  check('cambiar nombre sin teclado: siguiente nombre', (await page.evaluate(() => window.__calma.store())).folders[fids[0]].name === 'Música');
  await key('Escape');
  await longPress(); await key('ArrowDown', 3); await key('Enter');
  s = await shown();
  check('deshacer carpeta devuelve las apps a su sitio', Object.keys((await page.evaluate(() => window.__calma.store())).folders).length === 0 &&
    s.indexOf(PRIME) !== -1 && s.indexOf(DISNEY) === s.indexOf(PRIME) + 1, s);

  console.log('Centro de control:');
  await key('1'); // rojo
  check('rojo abre el centro de control', await page.$eval('#control', el => el.className.indexOf('open') !== -1));
  check('Netflix aparece en «Abiertas ahora»', (await page.textContent('#control')).indexOf('Abiertas ahoraNetflix') !== -1);
  await shot('11-control.png');
  await mock('/__reset', {});
  await key('Enter');
  await page.waitForFunction(() => true, null, {}); await page.waitForTimeout(700);
  let lg = await mock('/__log');
  check('Apagar manda KEY_POWER por el canal del mando', lg.some(e => e.key === 'KEY_POWER'), lg);
  await key('ArrowRight', 3); await key('Enter'); await page.waitForTimeout(700);
  lg = await mock('/__log');
  check('Subir volumen manda KEY_VOLUP y reutiliza el permiso', lg.some(e => e.key === 'KEY_VOLUP') && lg.filter(e => e.remote).pop().token === '4242', lg);
  await key('ArrowDown');
  await longPress();
  await page.waitForFunction(() => document.querySelector('#control').textContent.indexOf('Nada abierto') !== -1, null, { timeout: 5000 }).catch(() => {});
  lg = await mock('/__log');
  check('mantener OK en una app abierta la cierra', lg.some(e => e.api === 'close' && e.id === '3201907018807') && (await page.textContent('#control')).indexOf('Nada abierto') !== -1);
  await key('ArrowDown'); await key('Enter');
  check('Liberar memoria sin apps abiertas', (await page.textContent('#toast')).indexOf('memoria ya está libre') !== -1);
  await key('ArrowDown'); await key('ArrowRight', 2); await key('Enter');
  const dg = await page.textContent('#privacy');
  check('Diagnóstico desde el centro de control, con la última acción', dg.indexOf('Última acciónCerrar Netflix → ok') !== -1, dg.slice(0, 500));
  await key('Escape');
  check('Atrás vuelve al centro de control', (await page.evaluate(() => window.__calma.ui.zone)) === 'control');
  await key('Escape');
  check('Atrás cierra el centro de control', await page.$eval('#control', el => el.className.indexOf('open') === -1));

  console.log('YouTube sin anuncios (TizenTube):');
  await page.reload();
  await page.waitForSelector('#stage.ready', { timeout: 8000 });
  await page.waitForTimeout(400);
  check('foco inicial en YouTube sin anuncios', (await title()) === 'YouTube');
  await key('Enter');
  await page.waitForURL(/youtube\.com/, { timeout: 4000 }).catch(() => {});
  log = await mock('/__log');
  const lm = log.filter(e => e.ws === 5).pop();
  check('avisa a TizenBrew para inyectar TizenTube', lm && lm.payload.fullName === 'npm/@foxreis/tizentube', lm);
  check('navega a YouTube TV', page.url().indexOf('youtube.com/tv') !== -1, page.url());

  console.log('Sin API de la tele (plan B):');
  await mock('/__reset', { apiDown: true, sdbDown: true });
  const ctx2 = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  const p2 = await ctx2.newPage();
  p2.on('pageerror', e => errors.push(e.message));
  await p2.goto(URL);
  await p2.waitForSelector('#stage.ready', { timeout: 10000 });
  await p2.waitForTimeout(400);
  const s2 = await p2.evaluate(() => window.__calma.shown());
  check('muestra las apps conocidas igualmente', s2.indexOf('app:3201907018807') !== -1 && s2.length >= 10, s2.length);
  check('avisa de que no pudo consultar la tele', (await p2.textContent('#toast')).indexOf('No pude consultar') !== -1);
  await p2.keyboard.press('ArrowRight'); await p2.keyboard.press('Enter');
  await p2.waitForFunction(() => document.querySelector('#toast').textContent.indexOf('No se pudo') !== -1, null, { timeout: 8000 }).catch(() => {});
  check('sin API tizen ni REST: avisa del error al abrir', (await p2.textContent('#toast')).indexOf('No se pudo abrir') !== -1);
  await mock('/__reset', {});

  console.log('Errores de JavaScript:');
  check('ningún error en consola', errors.length === 0, errors);

  await browser.close();
  console.log('\n' + pass + ' ok, ' + fail + ' fallos. Capturas en ' + SHOTS);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
