# Calma

Inicio limpio para teles Samsung (Tizen): solo tus apps, sin anuncios ni recomendaciones.
Inspirado en la idea de CleanYourTV (que es para Android TV), hecho desde cero para Tizen
como módulo de [TizenBrew](https://github.com/reisxd/TizenBrew).

- Rejilla con **las apps que tiene instaladas tu tele** (se detectan solas al abrir).
- **YouTube sin anuncios**: si tienes TizenTube en TizenBrew, el icono de YouTube lo abre
  directamente y el YouTube normal (con anuncios) queda oculto.
- **Ordenar y ocultar apps** con el mando. El orden se guarda.
- **Carpetas** como en Apple TV (mantén OK en una app → Añadir a carpeta…).
- **Recientes** arriba a la derecha y, en cada app, cuándo la usaste por última vez.
- **Centro de control**: apagar la tele, volumen, apps abiertas (mantén OK para cerrarlas)
  y **liberar memoria** cerrando las apps que se quedan en segundo plano.
- **Logos reales** de las apps: Calma usa el icono que la propia tele tiene de cada app;
  si no lo puede leer, dibuja el logo de la marca (Netflix, HBO Max, Spotify…); y si no,
  el nombre en grande.
- **Fondos**: 4 colores (Noche, Grafito, Aurora, Atardecer) y 8 **paisajes** (montañas, lagos,
  costa…), con «Paisaje del día» que cambia solo. Las fotos son de Wikimedia Commons
  (créditos en [`app/bg/CREDITOS.md`](app/bg/CREDITOS.md)). Reloj y fecha.
- **Animaciones**: el paisaje de fondo respira (paneo lento tipo Ken Burns) y al abrir una app
  la baldosa crece mientras la pantalla se funde a oscuro. Se pueden apagar en Ajustes →
  Animaciones si la tele va justa.
- Punto verde en las apps abiertas en segundo plano.
- Opción para que **TizenBrew abra Calma directamente**.
- Guía de **privacidad** de la tele (cómo apagar el ACR y los anuncios por intereses).
- Un solo archivo, sin librerías, compatible con el navegador de Tizen 6 (2021).

## Instalar

Necesitas TizenBrew funcionando en la tele.

1. Abre TizenBrew y pulsa el **botón verde** para abrir el gestor de módulos.
2. Elige **Añadir módulo GitHub**.
3. Escribe `MANDABAL/calma-tv` y acepta.
4. Calma aparece en la lista de TizenBrew. Ábrela.

## Uso con el mando

| Mando | Qué hace |
|---|---|
| Flechas | moverse |
| OK | abrir la app |
| Mantener OK | menú de la app: abrir, cerrar, mover, ocultar, carpetas |
| Arriba | **Recientes**, y más arriba **Ordenar · Fondo · Ajustes · Control** |
| Ordenar → OK en una app | **Mover** (flechas + OK para soltar) u **Ocultar / Mostrar** |
| Atrás | salir de una carpeta, de Ordenar o cerrar paneles |
| Colores (si tu mando los tiene) | rojo = control · amarillo = ordenar · verde = ajustes · azul = fondo |

## Quitarlo / volver atrás

- **Que TizenBrew deje de abrir Calma al arrancar**: Calma → Ajustes →
  "Abrir Calma al abrir TizenBrew" → **No**.
- **Quitar Calma**: TizenBrew → botón verde → selecciona Calma → eliminar.
- Calma no cambia nada de la tele: no desinstala apps ni toca ajustes de Samsung.

## Límites (de Tizen, no de Calma)

- No sustituye el inicio de Samsung: el botón Home de la tele sigue abriendo el de Samsung.
  Calma se abre desde TizenBrew (o automáticamente al abrir TizenBrew).
- No puede desinstalar apps de sistema (Tizen no lo permite sin root).

## Cómo funciona

- Las apps se detectan con la API local de la tele (`127.0.0.1:8001/api/v2/applications/<id>`)
  y se abren con el **servicio de Calma** (`service/service.js`), que TizenBrew arranca al abrir Calma:
  escucha en `127.0.0.1:8093` y abre las apps por el puente sdb interno de la tele (`0 was_execute`),
  porque la página de un módulo no tiene la API de Tizen y la API REST rechaza (401) las órdenes
  que salen de la propia tele. Planes B y C: la API REST y `tizen.application.launch`.
- **Ajustes → Diagnóstico** muestra qué vía funciona y por qué falló el último intento.
- No hay «abrir Calma al encender la tele»: se quitó en 1.3.2. Al abrirse, TizenBrew se cierra
  y se relanza en modo depuración, y relanzarlo desde fuera en ese momento lo dejaba en bucle.
  El servicio de Calma nunca abre TizenBrew.
- **Lo más parecido a arrancar al encender, sin tocar la tele**: en la tele, General y
  privacidad → Opciones de pantalla de inicio → **Ejecución automática de la última app = Sí**
  y **Empezar con Smart Hub = No**. Deja TizenBrew (con Calma) como lo último abierto antes de
  apagar; al encender, la tele vuelve a esa app. Es un ajuste de Samsung, reversible, y
  depende del modelo. Reemplazar el botón Home de verdad exige reescribir claves del sistema
  de la tele (vía un fallo de `appinstall` + un binario nativo por firmware, estilo CleanFrame):
  no se intenta aquí, porque en esta tele el modo desarrollador apunta a `127.0.0.1` (sin sdb
  desde el portátil) y dejaría el Home de toda la casa dependiendo de TizenBrew, que ya falla a veces.
- Arranque instantáneo: se pinta con las apps de la última vez y se actualiza por detrás.
  Sin desenfoques de fondo (`backdrop-filter`), que son muy caros en el procesador de la tele.
- Los módulos de TizenBrew (como TizenTube) se abren con el websocket del servicio de TizenBrew
  (`ws://127.0.0.1:8081`), igual que hace el propio menú de TizenBrew.

## Desarrollo

```
cd dev
npm install
node mock-tv.js        # tele simulada: API de Samsung + servicio de TizenBrew
node test.js           # 107 comprobaciones con Chromium + capturas en dev/shots/
```
Abre `http://127.0.0.1:8081/module/gh%2FMANDABAL%2Fcalma-tv/app/index.html` en el navegador
para verlo (teclas 1-4 = botones de colores, Esc = Atrás).
