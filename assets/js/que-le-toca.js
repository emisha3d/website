/* Emisha — «¿Qué mantenimiento le toca a mi impresora?»
   /reparacion/mantenimiento-preventivo/que-le-toca/

   Todo pasa en el navegador: escoges marca → modelo → AMS/CFS/ACE → uso →
   materiales, y sale la lista partida en «Ya te toca», «Pronto» y «Todavía no».
   Los plazos salen de las guías de mantenimiento de cada fabricante (wiki de
   Bambu Lab, Creality y Anycubic, revisadas 2026-12-04); lo que no viene ahí
   va marcado como recomendación nuestra.

   Las respuestas se guardan en localStorage: si vuelves, ves tu lista otra
   vez y el tiempo que pasó ya cuenta. «Recuérdamelo» arma un .ics sin
   servidor. */
(function () {
  'use strict';

  var raiz = document.querySelector('[data-qlt]');
  if (!raiz) return;

  var LLAVE = 'emisha-que-le-toca-v1';
  var H_POR_ROLLO = 50;          // nuestra estimación: ~20 g por hora con boquilla 0.4
  var SEM_POR_MES = 4.345;
  var DIAS_POR_MES = 30.44;
  var AGENDAR = 'https://www.emisha.com.mx/reparacion/mantenimiento-preventivo/agendar/';
  var WA = '525575639255';

  /* --- Fuentes ---------------------------------------------------------- */
  var W = 'https://wiki.bambulab.com/en/';
  var FUENTE = {
    a1: { n: 'Bambu Lab, guía de mantenimiento de la A1', u: W + 'a1/maintenance/basic-maintenance' },
    a1m: { n: 'Bambu Lab, guía de mantenimiento de la A1 mini', u: W + 'a1-mini/maintenance/period-maintenance' },
    a2l: { n: 'Bambu Lab, guía de mantenimiento de la A2L', u: W + 'a2l/maintenance/period-maintenance' },
    p1: { n: 'Bambu Lab, guía de mantenimiento de la serie P1', u: W + 'p1/maintenance/p1p-maintenance' },
    x1: { n: 'Bambu Lab, guía de mantenimiento de la X1', u: W + 'x1/maintenance/basic-maintenance' },
    p2s: { n: 'Bambu Lab, guía de mantenimiento de la P2S', u: W + 'p2s/maintenance/period-maintenance' },
    x2d: { n: 'Bambu Lab, guía de mantenimiento de la X2D', u: W + 'x2d/maintenance/periodic-maintenance' },
    h2s: { n: 'Bambu Lab, guía de mantenimiento de la H2S', u: W + 'h2s/maintenance/period-maintenance' },
    h2d: { n: 'Bambu Lab, guía de mantenimiento de la H2D', u: W + 'h2/maintenance/period-maintenance' },
    h2c: { n: 'Bambu Lab, guía de mantenimiento de la H2C', u: W + 'h2c/maintenance/period-maintenance' },
    ams: { n: 'Bambu Lab, desgaste de los tubos PTFE del AMS', u: W + 'ams/troubleshooting/ptfe-damage-in-AMS' },
    ams2: { n: 'Bambu Lab, guía de mantenimiento del AMS 2 Pro', u: W + 'ams-2-pro/maintenance/basic-maintenance' },
    amsl: { n: 'Bambu Lab, guía de mantenimiento del AMS lite', u: W + 'ams-lite/maintenance/basic-maintenance' },
    k1: { n: 'Creality, mantenimiento de la serie K1', u: 'https://wiki.creality.com/en/k1-flagship-series/k1c/maintenance-tips' },
    k2: { n: 'Creality, mantenimiento periódico de la K2 Plus', u: 'https://wiki.creality.com/en/k2-flagship-series/k2-plus/maintenance-tips' },
    hi: { n: 'Creality, mantenimiento de la Hi', u: 'https://wiki.creality.com/en/cr-series/creality-hi/basic-kit' },
    cfs: { n: 'Creality, mantenimiento de los tubos PTFE del CFS', u: 'https://wiki.creality.com/en/cfs/replace-worn-cfs-ptfe-tube-maintenance' },
    ks1: { n: 'Anycubic, recomendaciones de mantenimiento de la Kobra S1 Max', u: 'https://wiki.anycubic.com/en/fdm-3d-printer/kobra-s1-max-combo/maintenance-recommendations' }
  };

  /* --- Modelos (los mismos del formulario de /reparacion/) --------------- */
  var MARCAS = [
    { id: 'bambu', nombre: 'Bambu Lab', sub: 'A1, P1, P2, X1, X2, H2 y H3' },
    { id: 'creality', nombre: 'Creality', sub: 'K1, K2, Hi y Ender-3 V3' },
    { id: 'anycubic', nombre: 'Anycubic', sub: 'Kobra S1, Kobra 3 y Kobra X' }
  ];
  var MODELOS = [
    { v: 'A1 mini', m: 'bambu', f: 'a1', img: 'a1-mini', fu: 'a1m', multi: 'AMS lite' },
    { v: 'A1', m: 'bambu', f: 'a1', img: 'a1', fu: 'a1', multi: 'AMS lite' },
    { v: 'A2L', m: 'bambu', f: 'a2l', img: 'a2l', fu: 'a2l', multi: 'AMS lite' },
    { v: 'P1P', m: 'bambu', f: 'p1', img: 'p1p', fu: 'p1', multi: 'AMS' },
    { v: 'P1S', m: 'bambu', f: 'p1', img: 'p1s', fu: 'p1', multi: 'AMS', filtro: 1 },
    { v: 'P2S', m: 'bambu', f: 'p2', img: 'p2s', fu: 'p2s', multi: 'AMS', filtro: 1 },
    { v: 'X1 Carbon', m: 'bambu', f: 'p1', img: 'x1-carbon', fu: 'x1', multi: 'AMS', filtro: 1, lidar: 1 },
    { v: 'X1E', m: 'bambu', f: 'p1', img: 'x1e', fu: 'x1', multi: 'AMS', filtro: 1, lidar: 1 },
    { v: 'X2D', m: 'bambu', f: 'p2', img: 'x2d', fu: 'x2d', multi: 'AMS', filtro: 1, x2d: 1 },
    { v: 'H2S', m: 'bambu', f: 'h2', img: 'h2s', fu: 'h2s', multi: 'AMS', filtro: 1 },
    { v: 'H2D', m: 'bambu', f: 'h2', img: 'h2d', fu: 'h2d', multi: 'AMS', filtro: 1, dual: 1 },
    { v: 'H2D Pro', m: 'bambu', f: 'h2', img: 'h2d-pro', fu: 'h2d', multi: 'AMS', filtro: 1, dual: 1 },
    { v: 'H2C', m: 'bambu', f: 'h2', img: 'h2c', fu: 'h2c', multi: 'AMS', filtro: 1, dual: 1 },
    { v: 'H3C', m: 'bambu', f: 'h2', img: 'h3c', fu: 'h2c', multi: 'AMS', filtro: 1, h3c: 1 },
    { v: 'Creality K1', m: 'creality', f: 'k1', img: 'creality-k1', fu: 'k1', multi: 'CFS' },
    { v: 'Creality K1C', m: 'creality', f: 'k1', img: 'creality-k1', fu: 'k1', multi: 'CFS', filtro: 1 },
    { v: 'Creality K1 Max', m: 'creality', f: 'k1', img: 'creality-k1', fu: 'k1', multi: 'CFS', filtro: 1, lidar: 1 },
    { v: 'Creality K2 Plus', m: 'creality', f: 'k2', img: 'creality-k2', fu: 'k2', multi: 'CFS', filtro: 1 },
    { v: 'Creality K2 Pro', m: 'creality', f: 'k2', img: 'creality-k2', fu: 'k2', multi: 'CFS', filtro: 1 },
    { v: 'Creality K2 SE', m: 'creality', f: 'k2', img: 'creality-k2', fu: 'k2', multi: 'CFS', filtro: 1 },
    { v: 'Creality Hi', m: 'creality', f: 'hi', img: 'creality-hi', fu: 'hi', multi: 'CFS' },
    { v: 'Creality Ender-3 V3', m: 'creality', f: 'e3', img: 'creality-ender-3-v3', multi: '' },
    { v: 'Creality Ender-3 V3 KE', m: 'creality', f: 'e3', img: 'creality-ender-3-v3', multi: '', ruedas: 1 },
    { v: 'Creality Ender-3 V3 SE', m: 'creality', f: 'e3', img: 'creality-ender-3-v3', multi: '', ruedas: 1 },
    { v: 'Anycubic Kobra S1', m: 'anycubic', f: 'ks1', img: 'anycubic-kobra-s1', fu: 'ks1', multi: 'ACE Pro' },
    { v: 'Anycubic Kobra S1 Max', m: 'anycubic', f: 'ks1', img: 'anycubic-kobra-s1', fu: 'ks1', multi: 'ACE Pro' },
    { v: 'Anycubic Kobra 3', m: 'anycubic', f: 'k3', img: 'anycubic-kobra-3', multi: 'ACE Pro' },
    { v: 'Anycubic Kobra 3 V2', m: 'anycubic', f: 'k3', img: 'anycubic-kobra-3', multi: 'ACE Pro' },
    { v: 'Anycubic Kobra 3 Max', m: 'anycubic', f: 'k3', img: 'anycubic-kobra-3', multi: 'ACE Pro' },
    { v: 'Anycubic Kobra X', m: 'anycubic', f: 'kx', img: 'anycubic-kobra-x', multi: 'ACE 2 Pro' }
  ];
  function modeloPor(v) { for (var i = 0; i < MODELOS.length; i++) if (MODELOS[i].v === v) return MODELOS[i]; return null; }
  function nombreCorto(mo) { return mo.m === 'bambu' ? 'Bambu Lab ' + mo.v : mo.v; }

  /* --- Tareas ----------------------------------------------------------- */
  /* Cada tarea: t título, q qué es, c cada {m meses, h horas, r rollos} (lo
     primero que llegue), txt el plazo dicho en palabras, fu fuente (clave de
     FUENTE) o null = nuestra, quien 'tu' | 'taller' | 'ambos', como. Sin c =
     solo cuando hay síntoma. */
  function tareas(mo, p) {
    var L = [];
    var abr = p.abr, vol = p.vol, multi = p.multi;
    var hDia = p.semana / 7;
    function add(o) { L.push(o); }
    var fu = mo.fu || null;

    if (mo.f === 'a1') {
      add({ t: 'Limpiar y aceitar los rieles' + (mo.v === 'A1 mini' ? ' X, Y y Z' : ' X y Y'), c: { m: 1 }, txt: 'Cada mes', fu: fu, quien: 'tu',
        q: 'Los rieles metálicos por donde corren el cabezal y la cama. Sin aceite se desgastan, hacen ruido y se oxidan.',
        como: 'Quita con pinzas los hilos de plástico, limpia con un trapo sin pelusa y pon unas gotas del aceite que viene en la caja. Mueve el cabezal y la cama de punta a punta. En el riel X va aceite, nunca grasa: Bambu Lab lo prohíbe.' });
      add({ t: 'Engrasar los husillos del eje Z', c: { m: 3 }, txt: 'Cada 3 meses', fu: fu, quien: 'tu',
        q: 'Los tornillos largos que suben y bajan el eje X.',
        como: 'Lleva el cabezal a la zona de purga, pon grasa (la de la caja, no el aceite) en la parte de trabajo de los husillos y sube y baja el eje para repartirla.' });
      add({ t: 'Aceitar las poleas de los ejes X y Y', c: { m: 3 }, txt: 'Cada 3 meses', fu: fu, quien: 'ambos',
        q: 'Las poleas donde regresan las correas. Si se secan, rechinan y frenan.',
        como: 'Hay que quitar tapas y el purgador. Ojo: si el cabezal se sale del riel se caen las balitas del carro. Si nunca lo has hecho, mejor tráenosla.' });
      add({ t: 'Limpiar el hotend y su calentador', c: { m: 1, r: abr ? 2 : 5 }, txt: abr ? 'Cada mes o cada 2 rollos con fibra' : 'Cada mes o cada 5 rollos', fu: fu, quien: 'tu',
        q: 'Los restos pegados en el hotend y el calentador falsean la lectura de temperatura.',
        como: 'Con el hotend frío (menos de 60 °C), quita el calcetín de silicón, saca el hotend y limpia el calentador con un trapo con alcohol. Vuelve a poner el calcetín: sin él salen avisos de temperatura.' });
      add({ t: 'Limpiar los engranes del extrusor', c: { r: abr ? 2 : 5 }, txt: abr ? 'Cada 2 rollos con fibra de carbono' : 'Cada 5 rollos de PLA o PETG', fu: fu, quien: 'ambos',
        q: 'El polvo de filamento hace que el engrane patine y deje de empujar.',
        como: 'Lo rápido: quita el bloque de presión y sopla con perilla. Si hay que sacar el juego de engranes, es desarmar el extrusor: mejor en el taller.' });
      add({ t: 'Revisar la cuchilla del cortador', c: { r: 3 }, txt: 'Cada 3 rollos', fu: fu, quien: 'tu',
        q: 'Corta el filamento en cada cambio de color. Desafilada, se atora el cambio y pierde pasos.',
        como: 'Quita el bloque de presión y revisa que la cuchilla no esté mellada. Si lo está, se cambia la cuchilla.' });
      add({ t: 'Cambiar el tubo PTFE al cabezal', c: { r: abr ? 2 : 6 }, txt: abr ? 'Cada 2 rollos con fibra o madera' : 'Cada 6 rollos', fu: fu, quien: 'tu',
        q: 'El tubo blanco que lleva el filamento al cabezal. Por dentro se gasta y frena el filamento.',
        como: 'Aprieta el conector del hub y jala el tubo hacia arriba. El repuesto es de 4 mm por fuera y 2.5 mm por dentro.' });
      add({ t: 'Tensar las correas', c: null, txt: 'Cuando la impresora lo pida', fu: fu, quien: 'tu',
        q: 'La A1 revisa sola la tensión en la calibración de vibraciones y te avisa con un mensaje (HMS).',
        como: 'Afloja el tornillo tensor, mueve el eje 2 o 3 veces y vuelve a apretar. No quites del todo el tornillo del tensor Y.' });
    }

    if (mo.f === 'a2l') {
      add({ t: 'Limpiar y aceitar el riel del eje X', c: { m: 1 }, txt: 'Cada mes', fu: fu, quien: 'tu',
        q: 'El riel lineal del cabezal. Sin aceite se desgasta y hace ruido.',
        como: 'Limpia con trapo sin pelusa, pon unas gotas de aceite y mueve el cabezal de punta a punta.' });
      add({ t: 'Lubricar el eje Y', c: { h: 200 }, txt: 'Cada 200 horas (la impresora avisa)', fu: fu, quien: 'tu',
        q: 'Las guías y ruedas metálicas de la cama.',
        como: 'Sigue el aviso de la impresora: limpiar las guías y lubricarlas como dice la guía del fabricante.' });
      add({ t: 'Limpiar los ventiladores del cabezal', c: { m: 1 }, txt: 'Cada mes', fu: fu, quien: 'tu',
        q: 'El del hotend y el de capa. Con pelusa, el hotend se calienta de más y se tapa.',
        como: 'Con la impresora apagada, quita la pelusa con pinzas y brocha.' });
      add({ t: 'Limpiar los engranes del extrusor', c: { r: abr ? 2 : 5 }, txt: abr ? 'Cada 2 rollos con fibra' : 'Cada 5 rollos', fu: fu, quien: 'ambos',
        q: 'El polvo de filamento hace que el engrane patine. De paso se limpia la placa de sensores.',
        como: 'Lo rápido es soplar con perilla. Si hay que desarmar el extrusor, mejor en el taller.' });
      add({ t: 'Revisar la cuchilla del cortador', c: { r: 3 }, txt: 'Cada 3 rollos', fu: fu, quien: 'tu',
        q: 'Desafilada, falla el cambio de color.', como: 'Revisa que no esté mellada y cámbiala si hace falta.' });
      add({ t: 'Cambiar el tubo PTFE al cabezal', c: { r: abr ? 2 : 6 }, txt: abr ? 'Cada 2 rollos con fibra o madera' : 'Cada 6 rollos', fu: fu, quien: 'tu',
        q: 'Se gasta por dentro y frena el filamento.', como: 'Es de 4 mm por fuera y 2.5 mm por dentro.' });
      add({ t: 'Revisar la tensión de las correas', c: { m: 3 }, txt: 'Cada 3 meses (nuestra recomendación)', fu: null, quien: 'tu',
        q: 'Bambu Lab pide ajustarlas de vez en cuando aunque la impresora no avise; el plazo es nuestro.',
        como: 'Sigue el procedimiento de tensado de la guía del fabricante.' });
    }

    if (mo.f === 'p1') {
      var x1 = mo.fu === 'x1';
      add({ t: 'Limpiar las varillas de carbono del eje X', c: vol ? { m: 1, r: 5 } : { m: 1 }, txt: vol ? 'Cada mes, o cada 5 rollos de ABS/ASA' : 'Cada mes', fu: fu, quien: 'tu',
        q: 'Las dos varillas negras por donde corre el cabezal. No llevan grasa: solo se limpian.',
        como: 'Trapo de microfibra con alcohol isopropílico, a lo largo de cada varilla, 2 o 3 veces, moviendo el cabezal para limpiar toda la longitud. Nunca grasa: según Bambu Lab, frena el cabezal y desgasta antes de tiempo.' });
      add({ t: 'Limpiar las varillas de los ejes Y y Z', c: vol ? { m: 1, r: 5 } : { m: 1 }, txt: vol ? 'Cada mes, o cada 5 rollos de ABS/ASA' : 'Cada mes', fu: fu, quien: 'tu',
        q: 'Las varillas metálicas de 8 mm. El polvo se junta y frena el movimiento.',
        como: 'Trapo sin pelusa con alcohol. Si las limpias con alcohol, deja después una capa delgada de aceite o grasa para que no se oxiden, y que el alcohol no llegue a los baleros.' });
      add({ t: 'Antióxido en las varillas Y y Z', c: { m: 3 }, txt: 'Cada 3 meses', fu: fu, quien: 'ambos',
        q: 'Las varillas son de acero: sin protección se oxidan, sobre todo en lugares húmedos.',
        como: 'Rocía un poco de aceite antióxido en un trapo y pásalo por las varillas. Las de atrás piden quitar el panel trasero: si no quieres abrirla, tráenosla.' });
      add({ t: 'Engrasar los 3 husillos del eje Z', c: { m: 3 }, txt: 'Cada 3 meses', fu: fu, quien: 'tu',
        q: 'Los tornillos que suben y bajan la cama.',
        como: 'Límpialos, pon una capa delgada de grasa con la cama arriba, bájala, pon otra capa y vuelve a mandar a home. Repite y limpia el sobrante junto a las tuercas.' });
      add({ t: 'Revisar la cuchilla del cortador', c: { r: abr ? 1.5 : 4 }, txt: abr ? 'Cada 1 a 2 rollos de PA-CF/PA-GF' : 'Cada 3 a 5 rollos', fu: fu, quien: 'ambos',
        q: 'Corta el filamento en cada cambio. Desafilada, falla la retracción del AMS.',
        como: 'Bambu Lab calcula que se desafila después de unos 5,000 a 7,000 cortes. Cambiarla pide abrir el cabezal: sencillo si ya lo has hecho, si no, tráenosla.' });
      add({ t: 'Revisar el tubo PTFE al cabezal', c: { r: abr ? 5 : 10 }, txt: abr ? 'Cada 5 rollos de abrasivos' : 'Cada 10 rollos', fu: 'p1', quien: 'tu',
        q: 'El tubo que lleva el filamento del AMS o del carrete al extrusor.',
        como: 'Presiona el conector con una llave Allen y jala el tubo. Cuidado con el cable plano negro del sensor de filamento.' });
      if (mo.filtro) add({ t: 'Cambiar el filtro de carbón activado', c: hDia >= 16 ? { m: 1 } : { h: 720 }, txt: hDia >= 16 ? 'Cada mes (uso de producción)' : 'Cada 3 meses si imprime unas 8 h al día (≈720 h)', fu: fu, quien: 'tu',
        q: 'Atrapa parte de lo que suelta el plástico al imprimir.', como: 'Se saca el viejo y se pone el nuevo, sin herramienta.' });
      if (mo.lidar) add({ t: 'Limpiar el lidar', c: null, txt: vol ? 'Cada 3 a 5 días con ABS' : 'Cuando salga un error', fu: fu, quien: 'tu',
        q: 'La cámara y el láser que calibran la primera capa.',
        como: 'Microfibra o cotonete con alcohol isopropílico, suave.' });
      add({ t: 'Revisar la tensión de las correas', c: { m: 6, h: 500 }, txt: 'Cada 6 meses o 500 horas (nuestra recomendación)', fu: null, quien: 'ambos',
        q: 'Una correa floja da capas corridas y líneas en las paredes.',
        como: 'Bambu Lab tiene guía de tensado para la serie' + (x1 ? ' X1' : ' P1') + '. Lo revisamos en cada mantenimiento.' });
    }

    if (mo.f === 'p2') {
      var xy = hDia >= 5 ? 1 : hDia >= 1 ? 2 : 3, z = hDia >= 5 ? 3 : hDia >= 1 ? 4 : 5;
      var uso = hDia >= 5 ? 'imprimes 5 h o más al día' : hDia >= 1 ? 'imprimes de 1 a 5 h al día' : 'imprimes menos de 1 h al día';
      add({ t: 'Limpiar y aceitar los ejes X y Y', c: { m: xy }, txt: 'Cada ' + (xy === 1 ? 'mes' : xy + ' meses') + ' (porque ' + uso + ')', fu: fu, quien: 'tu',
        q: 'Las flechas por donde corre el cabezal. Llevan aceite, no grasa.',
        como: 'Limpia con alcohol hasta que no salga mugre, pon 1 o 2 gotas de aceite cada 5 cm y mueve el cabezal despacio de punta a punta 3 a 5 veces. Al final corre la calibración completa.' });
      add({ t: 'Mantenimiento del eje Z', c: { m: z }, txt: 'Cada ' + z + ' meses (porque ' + uso + ')', fu: fu, quien: 'tu',
        q: 'Los 3 husillos (con grasa) y las 2 guías (con aceite) que suben y bajan la cama.',
        como: 'Baja la cama hasta abajo, limpia husillos y guías con alcohol, grasa en los husillos y aceite en las guías, y sube y baja la cama 3 a 5 veces. Después, calibración completa.' });
      add({ t: 'Revisar la cuchilla del cortador', c: { r: abr ? (mo.x2d ? 8 : 6) : 10 }, txt: abr ? (mo.x2d ? 'Cada 6 a 10 rollos de abrasivos' : 'Cada 4 a 10 rollos de abrasivos') : 'Cada 8 a 12 rollos', fu: fu, quien: 'ambos',
        q: 'Si el AMS falla al descargar, casi siempre es la cuchilla que ya no corta completo.',
        como: 'Revisa el filo y cámbiala si está desafilada.' });
      add({ t: 'Limpiar la cámara', c: { m: vol ? 3 : 6 }, txt: vol ? 'Más seguido con ABS (cada 3 meses, nuestra cuenta)' : 'Cada 6 meses', fu: fu, quien: 'tu',
        q: 'Los vapores del plástico la empañan y la vista remota se ve borrosa.', como: 'Trapo con un poco de alcohol, bien exprimido.' });
      if (mo.filtro) add({ t: 'Revisar el filtro de carbón activado', c: { m: 3 }, txt: 'Cada 3 meses (nuestra recomendación)', fu: null, quien: 'tu',
        q: 'Bambu Lab pide cambiarlo cuando esté muy sucio; el plazo para revisarlo es nuestro.', como: 'Se abre la tapa del costado y se jala por las asas.' });
      add({ t: 'Limpiar y engrasar los engranes del extrusor', c: { m: 6, h: 500 }, txt: 'Cada 6 meses o 500 horas (nuestra recomendación)', fu: null, quien: 'taller',
        q: 'Bambu Lab pide limpiarlos y engrasarlos, pero sin plazo fijo.' + (mo.x2d ? ' En la X2D también el extrusor auxiliar.' : ''),
        como: 'Es desarmar el extrusor y soltar un cable plano delicado. Lo hacemos en el mantenimiento.' });
    }

    if (mo.f === 'h2') {
      var tres = vol ? 1 : 3;
      var nt = vol ? ' (cada mes si imprimes filamentos de alta temperatura seguido)' : '';
      add({ t: 'Limpiar y aceitar el riel del eje X', c: { m: 1 }, txt: 'Cada mes', fu: fu, quien: 'tu',
        q: 'El riel lineal del cabezal.', como: 'Límpialo y pon aceite (no grasa). Mueve el cabezal de punta a punta.' });
      add({ t: 'Limpiar y aceitar las varillas del eje Y', c: { m: tres }, txt: 'Cada 3 meses' + nt, fu: fu, quien: 'tu',
        q: 'Las varillas por donde corre el cabezal hacia adelante y atrás.', como: 'Trapo con alcohol y luego aceite.' });
      add({ t: 'Limpiar y engrasar husillos y varillas del eje Z', c: { m: tres }, txt: 'Cada 3 meses' + nt, fu: fu, quien: 'tu',
        q: 'Lo que sube y baja la cama.', como: 'Limpia con alcohol y pon grasa en los husillos.' });
      add({ t: 'Limpiar cabezal, cámaras, sensor de flama y ventiladores', c: { m: tres }, txt: 'Cada 3 meses' + nt, fu: fu, quien: 'tu',
        q: 'Cámaras, sensor de flama, ventilador auxiliar y de escape, rejilla y tapa del filtro.', como: 'Trapo con poco alcohol, bien exprimido. Los ventiladores con la impresora apagada.' });
      if (mo.dual) add({ t: 'Limpiar el riel de elevación de la boquilla izquierda', c: { m: 1 }, txt: 'Cada mes', fu: fu, quien: 'ambos',
        q: 'El mecanismo que sube y baja la boquilla que no está imprimiendo.', como: 'Sigue la guía de lubricación de la serie H2. Si algo se siente duro, tráenosla.' });
      add({ t: 'Revisar la cuchilla del cortador', c: { r: abr ? 1.5 : 4 }, txt: abr ? 'Cada 1 a 2 rollos de PA-CF/PA-GF' : 'Cada 3 a 5 rollos', fu: fu, quien: 'ambos',
        q: 'Desafilada, falla el cambio de filamento.', como: 'Revisa el filo y cámbiala si hace falta.' });
      add({ t: 'Limpiar el hotend', c: { r: abr ? 2 : 5 }, txt: abr ? 'Cada 2 rollos con fibra de carbono' : 'Cada 5 rollos', fu: mo.dual || mo.h3c ? fu : 'h2c', quien: 'tu',
        q: 'Si ya se ve gastado o gotea y la limpieza no lo arregla, se cambia el hotend.', como: 'Calienta la boquilla a unos 250 °C, sácala con guantes térmicos y límpiala con papel; luego limpia el bloque calefactor.' });
      add({ t: 'Limpiar los engranes del extrusor', c: { m: 3 }, txt: 'Cada 3 meses (y revísalos cada semana)', fu: 'h2s', quien: 'ambos',
        q: 'Si ves polvo en los engranes, toca limpiar. Si están gastados, se cambian.', como: 'Lo rápido es soplar. Desarmar el extrusor, mejor en el taller.' });
    }

    if (mo.f === 'k1') {
      add({ t: 'Limpiar el eje X', c: vol ? { h: 300, r: 5 } : { h: 300 }, txt: vol ? 'Cada 300 horas, o cada 5 rollos de ABS/ASA' : 'Cada 300 horas', fu: fu, quien: 'tu',
        q: 'La varilla del cabezal con bujes de grafito: con el tiempo sale una pasta negra que frena el cabezal y da líneas en las capas.',
        como: 'Trapo sin pelusa con alcohol isopropílico y luego una capa delgada de la grasa que viene con la impresora, como indica Creality.' });
      add({ t: 'Limpiar las varillas Y y Z', c: vol ? { h: 300, r: 5 } : { h: 300 }, txt: vol ? 'Cada 300 horas, o cada 5 rollos de ABS/ASA' : 'Cada 300 horas', fu: fu, quien: 'tu',
        q: 'El polvo se junta y frena el movimiento.', como: 'Trapo sin pelusa con alcohol.' });
      add({ t: 'Antióxido en el eje Y', c: { m: 6 }, txt: 'Cada 6 meses', fu: fu, quien: 'tu',
        q: 'Protege las varillas de la oxidación.', como: 'Un poco de aceite antióxido o grasa en un trapo, y pásalo por las varillas.' });
      add({ t: 'Engrasar los 3 husillos del eje Z', c: { h: 300 }, txt: 'Cada 300 horas', fu: fu, quien: 'tu',
        q: 'Los tornillos que suben y bajan la cama.', como: 'Limpia, pon una capa delgada de grasa, mueve la cama arriba y abajo y limpia el sobrante junto a las tuercas.' });
      add({ t: 'Calibrar vibraciones y nivelación', c: { h: 300 }, txt: 'Cada 300 horas', fu: fu, quien: 'tu',
        q: 'La optimización de vibraciones y la nivelación automática.', como: 'Desde la pantalla, con la cama limpia.' });
      if (mo.filtro) add({ t: 'Cambiar el filtro de carbón activado', c: hDia >= 16 ? { m: 1 } : { h: 720 }, txt: hDia >= 16 ? 'Cada mes (uso de producción)' : 'Cada 3 meses si imprime unas 8 h al día (≈720 h)', fu: fu, quien: 'tu',
        q: 'Atrapa parte de lo que suelta el plástico.', como: 'Se saca el viejo y se pone el nuevo.' });
      if (mo.lidar) add({ t: 'Limpiar el lidar', c: null, txt: vol ? 'Cada 3 a 5 días con ABS' : 'Cuando salga un error', fu: fu, quien: 'tu',
        q: 'La cámara y el láser de la K1 Max.', como: 'Microfibra o cotonete con alcohol isopropílico.' });
      add({ t: 'Revisar la tensión de las correas', c: { m: 6, h: 500 }, txt: 'Cada 6 meses o 500 horas (nuestra recomendación)', fu: null, quien: 'ambos',
        q: 'Una correa floja da capas corridas.', como: 'Lo revisamos en cada mantenimiento.' });
    }

    if (mo.f === 'k2') {
      add({ t: 'Revisar y proteger los rieles del eje X', c: { m: 1 }, txt: 'Cada mes', fu: fu, quien: 'tu',
        q: 'Los rieles del cabezal.', como: 'Limpia con trapo sin pelusa y pon una capa delgada de aceite antióxido para metal.' });
      add({ t: 'Engrasar las varillas Y y Z', c: { m: 3 }, txt: vol ? 'Cada 3 meses (Creality pide cada 5 días si imprimes mucho ABS/ASA)' : 'Cada 3 meses', fu: fu, quien: 'tu',
        q: 'Las varillas por donde se mueven el cabezal y la cama.', como: 'Límpialas con trapo y pon grasa.' });
      add({ t: 'Engrasar los husillos del eje Z', c: { m: 3 }, txt: 'Cada 3 meses', fu: fu, quien: 'tu',
        q: 'Los tornillos que suben y bajan la cama.', como: 'Límpialos con trapo y pon grasa.' });
      add({ t: 'Revisar la cuchilla del cortador', c: { r: abr ? 1 : 5 }, txt: abr ? 'Después de 1 rollo con fibra, si corta mucho' : 'Cada 5 rollos', fu: fu, quien: 'ambos',
        q: 'Desafilada, falla el cambio de filamento.', como: 'Sigue el procedimiento para sacarla y cámbiala si está gastada.' });
      add({ t: 'Correr la calibración de vibraciones', c: { m: 1 }, txt: 'Cada mes', fu: fu, quien: 'tu',
        q: 'El «input shaping» compensa las vibraciones del cabezal.', como: 'Desde la pantalla, sin filamento cargado (si no, falla la calibración del cortador).' });
      if (mo.filtro) add({ t: 'Cambiar el filtro de aire', c: hDia >= 16 ? { m: 1 } : { h: 720 }, txt: hDia >= 16 ? 'Cada mes (uso intensivo)' : 'Cada 3 meses si imprime unas 8 h al día (≈720 h)', fu: fu, quien: 'tu',
        q: 'Atrapa parte de lo que suelta el plástico.', como: 'Abre las dos tapas del filtro y cámbialo.' });
      add({ t: 'Revisar la tensión de las correas', c: { m: 6, h: 500 }, txt: 'Cada 6 meses o 500 horas (nuestra recomendación)', fu: null, quien: 'ambos',
        q: 'Una correa floja da capas corridas.', como: 'Lo revisamos en cada mantenimiento.' });
    }

    if (mo.f === 'hi') {
      add({ t: 'Revisar tornillos y limpiar los motores', c: { m: 1 }, txt: 'Cada mes', fu: fu, quien: 'tu',
        q: 'Tornillos flojos en los motores dan ruido y capas corridas; el polvo los calienta.', como: 'Aprieta lo que esté flojo, sin pasarte, y quita el polvo.' });
      add({ t: 'Calibrar la cama y revisar su cable', c: { m: 1 }, txt: 'Cada mes', fu: fu, quien: 'tu',
        q: 'Para que la temperatura de la cama sea pareja y el cable no se esté gastando.', como: 'Corre la calibración desde la pantalla y revisa el cable de la cama.' });
      add({ t: 'Revisar el tubo PTFE', c: { m: 1 }, txt: 'Cada mes', fu: fu, quien: 'tu',
        q: 'Si está gastado o tapado por dentro, frena el filamento.', como: 'Revísalo y cámbialo si está gastado.' });
      add({ t: 'Limpiar y lubricar los ejes', c: { m: 3 }, txt: 'Cada 3 meses (nuestra recomendación)', fu: null, quien: 'ambos',
        q: 'Guías, ruedas y husillo. Como la cama se mueve, aquí es donde más se nota el desgaste.', como: 'Limpia y lubrica según la guía del fabricante, o tráenosla.' });
    }

    if (mo.f === 'e3') {
      add({ t: 'Limpiar ejes y guías', c: { m: 1 }, txt: 'Cada mes (nuestra recomendación)', fu: null, quien: 'tu',
        q: 'Creality pide limpiar seguido las guías y quitar polvo y plástico pegado, sin dar un plazo.', como: 'Con la impresora apagada, trapo seco por guías y varillas.' });
      add({ t: 'Engrasar varillas y husillo', c: { m: 3 }, txt: 'Cada 3 meses (nuestra recomendación)', fu: null, quien: 'tu',
        q: 'Creality recomienda grasa en las varillas lisas.', como: 'Capa delgada de grasa y mueve el eje de punta a punta.' });
      add({ t: 'Revisar correas' + (mo.ruedas ? ' y ruedas' : ''), c: { m: 3 }, txt: 'Cada 3 meses (nuestra recomendación)', fu: null, quien: 'ambos',
        q: mo.ruedas ? 'En la KE y la SE la cama corre sobre ruedas: si se aflojan o se gastan, aparecen líneas y juego.' : 'Una correa floja da capas corridas.',
        como: 'Si al mover a mano sientes juego o golpeteo, hay algo flojo.' });
    }

    if (mo.f === 'ks1') {
      add({ t: 'Limpiar la varilla del eje X', c: { m: 1 }, txt: 'Cada mes', fu: fu, quien: 'tu',
        q: 'Lleva bujes de grafeno que ya lubrican: no lleva grasa.', como: 'Trapo sin pelusa con un poco de alcohol, hasta que quede lisa y sin polvo.' });
      add({ t: 'Limpiar y engrasar la varilla del eje Y', c: { m: 1 }, txt: 'Cada mes', fu: fu, quien: 'tu',
        q: 'La varilla por donde corre el cabezal hacia adelante y atrás.', como: 'Con la impresora apagada, quita el polvo, pon un poco de grasa y mueve el eje para repartirla.' });
      add({ t: 'Engrasar el husillo del eje Z', c: { m: 3 }, txt: 'Cada 3 meses', fu: fu, quien: 'tu',
        q: 'Si suena raro al subir o bajar, también toca.', como: 'Límpialo, pon grasa con la cama arriba y luego abajo. Aceite no: escurre por el husillo.' });
      add({ t: 'Revisar el cortador', c: { r: abr ? 1.5 : 4 }, txt: abr ? 'Más seguido con abrasivos (cada 1 a 2 rollos, nuestra cuenta)' : 'Cada 3 a 5 rollos', fu: fu, quien: 'ambos',
        q: 'Gastado, falla el cambio de color.', como: 'Se saca con llave Allen de 2 mm y se cambia completo.' });
      add({ t: 'Revisar la tensión de las correas', c: { m: 6, h: 500 }, txt: 'Cada 6 meses o 500 horas (nuestra recomendación)', fu: null, quien: 'ambos',
        q: 'Una correa floja da capas corridas.', como: 'Lo revisamos en cada mantenimiento.' });
    }

    if (mo.f === 'k3' || mo.f === 'kx') {
      add({ t: 'Limpiar ejes y guías', c: { m: 1 }, txt: 'Cada mes (nuestra recomendación)', fu: null, quien: 'tu',
        q: 'No encontramos un calendario publicado por Anycubic para este modelo; este plazo es nuestro.', como: 'Con la impresora apagada, quita polvo y plástico de guías y varillas.' });
      add({ t: 'Engrasar el husillo del eje Z', c: { m: 3 }, txt: 'Cada 3 meses (nuestra recomendación)', fu: null, quien: 'tu',
        q: 'Es el mismo plazo que Anycubic da para la Kobra S1.', como: 'Límpialo y pon grasa, no aceite.' });
      add({ t: 'Revisar correas' + (mo.f === 'k3' ? ', ruedas y eje Y de la cama' : ''), c: { m: 3 }, txt: 'Cada 3 meses (nuestra recomendación)', fu: null, quien: 'ambos',
        q: mo.f === 'k3' ? 'Como la cama se mueve, aquí es donde más desgaste vemos.' : 'Una correa floja da capas corridas.', como: 'Si al mover a mano sientes juego o golpeteo, hay algo flojo.' });
      add({ t: 'Revisar el cortador', c: { r: abr ? 1.5 : 4 }, txt: abr ? 'Cada 1 a 2 rollos con abrasivos (nuestra recomendación)' : 'Cada 3 a 5 rollos (nuestra recomendación)', fu: null, quien: 'ambos',
        q: 'Gastado, falla el cambio de color.', como: 'Revisa el filo y cámbialo si hace falta.' });
    }

    /* Multicolor */
    if (multi) {
      if (mo.m === 'bambu' && mo.multi === 'AMS lite') {
        add({ t: 'Cambiar los tubos PTFE del AMS lite', c: { m: hDia >= 20 ? 1 : 2 }, txt: hDia >= 20 ? 'Cada mes (imprime casi todo el día)' : 'Cada 2 meses', fu: 'amsl', quien: 'tu',
          q: 'Se gastan por la fricción del filamento; gastados, atoran la carga.', como: 'De paso limpia el hub del cabezal y revisa que las garras de los portacarretes no estén flojas.' });
      } else if (mo.m === 'bambu') {
        add({ t: 'Cambiar los tubos PTFE del AMS', c: { m: abr ? 1 : 2 }, txt: abr ? 'Cada mes con abrasivos' : 'Cada 2 meses', fu: 'ams', quien: 'ambos',
          q: 'Bambu Lab pide cambiarlos cada 2 meses en uso normal, o antes si se ven gastados.', como: 'Los de afuera son fáciles. Los de adentro piden abrir el AMS: los revisamos en su mantenimiento.' });
        add({ t: 'Cambiar o regenerar el desecante del AMS', c: { m: 1.5 }, txt: 'Cada 4 a 6 semanas, o cuando cambie de color', fu: 'ams2', quien: 'tu',
          q: 'El filamento húmedo se vuelve quebradizo y se rompe adentro del AMS.', como: 'Quita siempre la bolsa exterior del desecante nuevo antes de meterlo.' });
      } else if (mo.m === 'creality') {
        add({ t: 'Cambiar los tubos PTFE del CFS', c: { m: abr ? 1 : 2 }, txt: abr ? 'Revisar cada mes con fibra' : 'Cada 2 meses', fu: 'cfs', quien: 'ambos',
          q: 'Se gastan por dentro y causan atascos en el CFS.', como: 'Los tubos son de 4 mm por fuera y 2.5 mm por dentro. Los de adentro del hub, mejor en el taller.' });
      } else {
        add({ t: 'Revisar los tubos PTFE del ' + mo.multi, c: { m: abr ? 1 : 2 }, txt: (abr ? 'Cada mes con abrasivos' : 'Cada 2 meses') + ' (nuestra recomendación)', fu: null, quien: 'ambos',
          q: 'Usamos el mismo plazo que dan Bambu Lab y Creality para sus sistemas.', como: 'Revísalos por dentro y cámbialos si se ven gastados.' });
      }
    }

    /* Para todas */
    add({ t: 'Revisar el desgaste de la boquilla', c: abr ? { r: 2 } : { m: 3 }, txt: abr ? 'Cada 2 rollos con abrasivos (nuestra recomendación)' : 'Cada 3 meses (nuestra recomendación)', fu: null, quien: 'tu',
      q: abr ? 'Fibra de carbono, fibra de vidrio, glow, madera y metálicos se comen una boquilla de latón en pocos kilos. Con abrasivos usa boquilla de acero endurecido.' : 'Se gasta por dentro y en silencio: las paredes salen más gruesas y las esquinas pierden filo.',
      como: 'Mira la punta con luz: si ya no es redonda y pareja, o la calibración de flujo dejó de cuadrar, toca cambiarla.' });
    add({ t: 'Revisar si hay firmware nuevo', c: { m: 1 }, txt: 'Cada mes (nuestra recomendación)', fu: null, quien: 'tu',
      q: 'Las actualizaciones corrigen fallas y a veces cambian calibraciones.', como: 'Desde la pantalla o la app. Lee las notas antes: si algo te funciona bien y prefieres no tocarlo, también se vale.' });
    add({ t: 'Mantenimiento completo en el taller', c: { m: 6, h: 1000 }, txt: 'Cada 6 meses o 1000 horas (nuestra recomendación)', fu: null, quien: 'taller',
      q: 'Todo lo de arriba, más correas, extrusor, camino del filamento, calibración completa, prueba de impresión y reporte con fotos.', como: 'Lo agendas en línea; recepción de lunes a viernes de 12:00 a 18:00.', taller: 1 });
    return L;
  }

  /* --- Estado de cada tarea --------------------------------------------- */
  function calcular(mo, p) {
    var hDia = Math.max(p.semana, 0) / 7, rDia = hDia / H_POR_ROLLO;
    var L = tareas(mo, p);
    var hoy = new Date(); hoy.setHours(0, 0, 0, 0);
    L.forEach(function (t) {
      if (!t.c) { t.estado = 'no'; t.cond = 1; return; }
      var rat = 0, dias = Infinity;
      if (t.c.m) { rat = Math.max(rat, p.mSince / t.c.m); dias = Math.min(dias, (t.c.m - p.mSince) * DIAS_POR_MES); }
      if (t.c.h) { rat = Math.max(rat, p.hSince / t.c.h); if (hDia > 0) dias = Math.min(dias, (t.c.h - p.hSince) / hDia); }
      if (t.c.r) { var rs = p.hSince / H_POR_ROLLO; rat = Math.max(rat, rs / t.c.r); if (rDia > 0) dias = Math.min(dias, (t.c.r - rs) / rDia); }
      t.rat = rat;
      t.dias = dias;
      t.estado = rat >= 1 ? 'ya' : (rat >= 0.75 || dias <= 31) ? 'pronto' : 'no';
      if (isFinite(dias) && dias > 0) { var f = new Date(hoy); f.setDate(f.getDate() + Math.ceil(dias)); t.fecha = f; }
    });
    return L;
  }

  /* --- Precio ----------------------------------------------------------- */
  function precio(mo, multi, regresa) {
    var bambu = mo.m === 'bambu';
    var base = regresa ? 700 : bambu ? 700 : 1000;
    var extra = bambu && multi ? 300 : 0;
    var det = regresa ? 'Mantenimiento como cliente que regresa: $700' : bambu ? 'Mantenimiento Bambu Lab: $700' : 'Mantenimiento ' + (mo.m === 'creality' ? 'Creality' : 'Anycubic') + ': $1,000';
    if (extra) det += ' + AMS: $300';
    if (multi && !bambu) det += ' (' + (mo.m === 'creality' ? 'CFS' : 'ACE') + ' incluido)';
    return { total: base + extra, det: det };
  }
  function pesos(n) { return '$' + n.toLocaleString('es-MX'); }

  /* --- Estado de la página ---------------------------------------------- */
  var est = { marca: '', modelo: '', multi: false, semana: 10, compro: 6, ultimo: '', nunca: true, horas: '', abr: false, vol: false, tpu: false, regresa: false };
  var transcurrido = 0;   // meses desde que se guardaron las respuestas

  function guardar() {
    try { localStorage.setItem(LLAVE, JSON.stringify({ v: 1, guardado: Date.now(), r: est })); } catch (e) {}
  }
  function cargar() {
    try {
      var d = JSON.parse(localStorage.getItem(LLAVE) || 'null');
      if (!d || !d.r) return false;
      for (var k in est) if (Object.prototype.hasOwnProperty.call(d.r, k)) est[k] = d.r[k];
      transcurrido = Math.max(0, (Date.now() - (d.guardado || Date.now())) / 864e5 / DIAS_POR_MES);
      if (transcurrido > 0.03) {
        est.compro = redondear(num(est.compro) + transcurrido);
        if (!est.nunca && est.ultimo !== '') est.ultimo = redondear(num(est.ultimo) + transcurrido);
        if (est.horas !== '' && est.nunca) est.horas = Math.round(num(est.horas) + num(est.semana) * SEM_POR_MES * transcurrido);
      }
      return true;
    } catch (e) { return false; }
  }
  function redondear(x) { return Math.round(x * 10) / 10; }
  function num(v) { var n = parseFloat(String(v).replace(',', '.')); return isFinite(n) ? n : 0; }

  /* --- Elementos -------------------------------------------------------- */
  var $ = function (s) { return raiz.querySelector(s); };
  var gMarcas = $('[data-marcas]'), gModelos = $('[data-modelos]');
  var pasoModelo = $('[data-paso-modelo]'), pasoResto = $('[data-paso-resto]');
  var multiLabel = $('[data-multi-label]'), multiBox = $('[data-multi]'), multiWrap = $('[data-multi-wrap]');
  var fSemana = $('[name=semana]'), fCompro = $('[name=compro]'), fUltimo = $('[name=ultimo]'), fNunca = $('[name=nunca]'), fHoras = $('[name=horas]');
  var fAbr = $('[name=abr]'), fVol = $('[name=vol]'), fTpu = $('[name=tpu]'), fReg = $('[name=regresa]');
  var res = document.querySelector('[data-qlt-resultado]');

  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

  function pintarMarcas() {
    gMarcas.innerHTML = MARCAS.map(function (m) {
      return '<label class="picker__item picker__item--marca"><input type="radio" name="marca" value="' + m.id + '"' + (est.marca === m.id ? ' checked' : '') + '>' +
        '<span class="qlt-marca__nombre">' + esc(m.nombre) + '</span><span class="qlt-marca__sub">' + esc(m.sub) + '</span></label>';
    }).join('');
  }
  function pintarModelos() {
    var lista = MODELOS.filter(function (x) { return x.m === est.marca; });
    gModelos.innerHTML = lista.map(function (x) {
      var corto = x.v.replace(/^(Creality|Anycubic) /, '');
      return '<label class="picker__item"><input type="radio" name="modelo" value="' + esc(x.v) + '"' + (est.modelo === x.v ? ' checked' : '') + '>' +
        '<span class="picker__media"><img src="/assets/img/modelos/' + x.img + '.webp" alt="" width="64" height="64" loading="lazy"></span>' +
        '<span class="picker__label">' + esc(corto) + '</span></label>';
    }).join('');
  }
  function abrir(el, si) { el.hidden = !si; }

  function aCampos() {
    fSemana.value = est.semana; fCompro.value = est.compro === '' ? '' : Math.round(num(est.compro) * 10) / 10;
    fNunca.checked = !!est.nunca; fUltimo.value = est.nunca ? '' : est.ultimo; fUltimo.disabled = !!est.nunca;
    fHoras.value = est.horas; fAbr.checked = !!est.abr; fVol.checked = !!est.vol; fTpu.checked = !!est.tpu; fReg.checked = !!est.regresa;
    multiBox.checked = !!est.multi;
    raiz.querySelectorAll('[data-preset]').forEach(function (b) { b.setAttribute('aria-pressed', String(num(b.getAttribute('data-preset')) === num(est.semana))); });
  }
  function deCampos() {
    est.semana = Math.max(0, Math.min(168, num(fSemana.value)));
    est.compro = Math.max(0, num(fCompro.value));
    est.nunca = fNunca.checked;
    est.ultimo = est.nunca ? '' : (fUltimo.value === '' ? '' : Math.max(0, num(fUltimo.value)));
    est.horas = fHoras.value === '' ? '' : Math.max(0, Math.round(num(fHoras.value)));
    est.abr = fAbr.checked; est.vol = fVol.checked; est.tpu = fTpu.checked; est.regresa = fReg.checked;
    est.multi = multiBox.checked;
    fUltimo.disabled = est.nunca;
  }

  function perfil(mo) {
    var compro = num(est.compro);
    var mSince = est.nunca || est.ultimo === '' ? compro : Math.min(num(est.ultimo), compro || num(est.ultimo));
    var hEst = num(est.semana) * SEM_POR_MES * mSince;
    var hSince = hEst;
    if (est.horas !== '') hSince = est.nunca ? num(est.horas) : Math.min(hEst, num(est.horas));
    return { mSince: mSince, hSince: hSince, semana: num(est.semana), abr: est.abr, vol: est.vol, tpu: est.tpu, multi: est.multi && !!mo.multi };
  }

  function fmtFecha(d) { return d.toLocaleDateString('es-MX', { day: 'numeric', month: 'long', year: 'numeric' }); }
  function fmtMeses(m) { m = Math.round(m * 10) / 10; if (m < 1) return 'menos de un mes'; var r = Math.round(m); return r === 1 ? '1 mes' : r + ' meses'; }

  var QUIEN = { tu: 'Lo puedes hacer tú', taller: 'Mejor en el taller', ambos: 'Tú o en el taller' };

  function tarjeta(t) {
    var f = t.fu ? FUENTE[t.fu] : null;
    var cuando = '';
    if (t.estado === 'ya') cuando = 'Ya se pasó del plazo';
    else if (t.fecha && t.estado !== 'ya') cuando = 'Le toca más o menos el ' + fmtFecha(t.fecha);
    return '<details class="qlt-item qlt-item--' + t.estado + '">' +
      '<summary><span class="qlt-item__t">' + esc(t.t) + '</span>' +
      '<span class="qlt-item__meta"><span class="qlt-tag">' + esc(t.txt) + '</span>' +
      '<span class="qlt-tag qlt-tag--' + t.quien + '">' + QUIEN[t.quien] + '</span></span></summary>' +
      '<div class="qlt-item__body">' +
      (cuando ? '<p class="qlt-item__cuando">' + esc(cuando) + '</p>' : '') +
      '<p>' + esc(t.q) + '</p>' +
      '<p><strong>' + (t.quien === 'taller' ? 'Qué hacemos:' : 'Cómo:') + '</strong> ' + esc(t.como) + '</p>' +
      '<p class="qlt-fuente">' + (f ? 'Según el fabricante: <a href="' + f.u + '" target="_blank" rel="noopener">' + esc(f.n) + '</a> (en inglés).' : 'Recomendación nuestra, del taller.') + '</p>' +
      '</div></details>';
  }

  function rutina(mo, p) {
    var r = [
      '<li><strong>Placa:</strong> alcohol isopropílico en frío, o agua tibia con jabón si ya trae grasa. No la toques con los dedos ni le pases espátula de metal.</li>',
      '<li><strong>Ventiladores:</strong> revisa que no tengan pelusa y que giren libres (con la impresora apagada). ' + (mo.m === 'bambu' || mo.m === 'creality' ? 'El fabricante pide revisarlos cada semana.' : 'Recomendación nuestra.') + '</li>',
      '<li><strong>Limpiador de la boquilla y purga:</strong> sin restos de plástico antes de imprimir.</li>',
      '<li><strong>Engranes del extrusor:</strong> si ves polvo de filamento, sóplalo.</li>'
    ];
    if (p.vol) r.push('<li><strong>Con ABS o ASA:</strong> limpia la cámara cada semana' + (mo.lidar ? ' y el lidar cada 3 a 5 días' : '') + '.</li>');
    if (p.tpu) r.push('<li><strong>Con TPU:</strong> no lo pases por el ' + (mo.multi || 'sistema multicolor') + ': va directo del carrete. Revisa más seguido que no se haya enredado en el extrusor.</li>');
    return '<ul class="qlt-rutina">' + r.join('') + '</ul>';
  }

  function siguienteFecha(L) {
    var hayYa = L.some(function (t) { return t.estado === 'ya'; });
    var hoy = new Date(); hoy.setHours(0, 0, 0, 0);
    if (hayYa) { var d = new Date(hoy); d.setDate(d.getDate() + 7); return { fecha: d, tareas: L.filter(function (t) { return t.estado === 'ya'; }) }; }
    var prox = L.filter(function (t) { return t.fecha; }).sort(function (a, b) { return a.fecha - b.fecha; });
    if (!prox.length) return null;
    var f = prox[0].fecha;
    var lim = new Date(f); lim.setDate(lim.getDate() + 14);   // lo que cae en las mismas 2 semanas va junto
    return { fecha: f, tareas: prox.filter(function (t) { return t.fecha <= lim; }) };
  }

  var ultimo = null;

  function pintar() {
    var mo = modeloPor(est.modelo);
    if (!mo) { res.hidden = true; return; }
    var p = perfil(mo);
    var L = calcular(mo, p);
    var grupos = { ya: [], pronto: [], no: [] };
    L.forEach(function (t) { grupos[t.estado].push(t); });
    grupos.no.sort(function (a, b) { return (a.cond ? 1 : 0) - (b.cond ? 1 : 0) || (a.dias || 0) - (b.dias || 0); });
    grupos.ya.sort(function (a, b) { return b.rat - a.rat; });
    var pr = precio(mo, p.multi, est.regresa);
    var sig = siguienteFecha(L);
    ultimo = { mo: mo, p: p, L: L, sig: sig, pr: pr };

    var nombre = nombreCorto(mo) + (p.multi ? ' con ' + mo.multi : '');
    var rollos = p.hSince / H_POR_ROLLO;
    var resumen = 'Desde ' + (est.nunca || est.ultimo === '' ? 'que la compraste' : 'su último mantenimiento') + ' (' + fmtMeses(p.mSince) + '): unas <b>' + Math.round(p.hSince).toLocaleString('es-MX') + ' horas</b> de impresión, más o menos <b>' + (rollos < 1 ? 'menos de 1 rollo' : Math.round(rollos) + (Math.round(rollos) === 1 ? ' rollo' : ' rollos')) + '</b> de 1 kg.';

    function col(id, titulo, sub, arr) {
      return '<section class="qlt-col qlt-col--' + id + '" aria-labelledby="qlt-' + id + '">' +
        '<h3 id="qlt-' + id + '">' + titulo + ' <span class="qlt-count">' + arr.length + '</span></h3><p class="muted qlt-col__sub">' + sub + '</p>' +
        (arr.length ? arr.map(tarjeta).join('') : '<p class="muted qlt-vacio">Nada por ahora.</p>') + '</section>';
    }

    var waTxt = 'Hola, quiero agendar un mantenimiento preventivo para mi ' + nombre + '.' +
      (grupos.ya.length ? ' Según el checador ya le toca: ' + grupos.ya.slice(0, 5).map(function (t) { return t.t.toLowerCase(); }).join('; ') + '.' : '');

    res.innerHTML =
      '<div class="qlt-res__cab">' +
        '<div><span class="eyebrow eyebrow--accent">Tu ' + esc(nombre) + '</span>' +
        '<h2 class="qlt-res__h">' + (grupos.ya.length ? 'Ya le tocan ' + grupos.ya.length + (grupos.ya.length === 1 ? ' cosa' : ' cosas') : grupos.pronto.length ? 'Va bien, pero pronto le toca algo' : 'Va al día') + '</h2>' +
        '<p class="muted">' + resumen + '</p>' +
        (grupos.ya.length ? '<div class="qlt-ctas" style="margin-top:12px"><a class="btn btn--accent" href="/reparacion/mantenimiento-preventivo/agendar/">Que lo hagan en el taller · ' + pesos(pr.total) + '</a></div>' : '') +
        (transcurrido > 0.03 ? '<p class="qlt-nota">Guardamos tus respuestas de tu visita anterior y ya contamos el tiempo que pasó desde entonces (' + fmtMeses(transcurrido) + ').</p>' : '') +
        '</div></div>' +
      '<div class="qlt-cols">' +
        col('ya', 'Ya te toca', 'Se pasó del plazo del fabricante o del nuestro.', grupos.ya) +
        col('pronto', 'Pronto', 'En el próximo mes, más o menos.', grupos.pronto) +
        col('no', 'Todavía no', 'Lo que falta más tiempo, o solo cuando dé señales.', grupos.no) +
      '</div>' +
      '<div class="grid grid--2 qlt-abajo">' +
        '<div class="card"><h3>Lo de cada semana</h3><p class="muted" style="margin-bottom:10px">Cinco minutos, siempre, sin importar las horas.</p>' + rutina(mo, p) + '</div>' +
        '<div class="card qlt-precio"><h3>¿Prefieres que lo hagamos nosotros?</h3>' +
          '<p class="qlt-precio__total">' + pesos(pr.total) + ' <small>con IVA incluido</small></p>' +
          '<p class="muted">' + esc(pr.det) + '. Sin diagnóstico aparte. Refacciones solo si hacen falta y con tu autorización. Garantía de 90 días.</p>' +
          '<div class="qlt-ctas">' +
            '<a class="btn btn--accent" href="/reparacion/mantenimiento-preventivo/agendar/">Agendar mi mantenimiento</a>' +
            (sig ? '<button type="button" class="btn btn--ghost" data-ics>Recuérdamelo el ' + esc(sig.fecha.toLocaleDateString('es-MX', { day: 'numeric', month: 'long' })) + '</button>' : '') +
          '</div>' +
          '<p class="muted" style="margin-top:12px;font-size:.92rem">¿Prefieres WhatsApp? <a href="https://wa.me/' + WA + '?text=' + encodeURIComponent(waTxt) + '" target="_blank" rel="noopener">Escríbenos al 55 7563 9255</a>.</p>' +
          (sig ? '<p class="muted" style="font-size:.85rem;margin-top:8px">«Recuérdamelo» baja un archivo de calendario (.ics) que abres en tu celular o computadora. No te pedimos correo.</p>' : '') +
        '</div>' +
      '</div>' +
      '<p class="qlt-pie muted">Contamos todo desde ' + (est.nunca ? 'que la compraste' : 'tu último mantenimiento completo') + '. Las horas y los rollos son estimados: un rollo de 1 kg dura unas ' + H_POR_ROLLO + ' horas de impresión (cuenta nuestra). Si tu impresora muestra las horas reales, ponlas arriba y sale más exacto. ' +
        '<button type="button" class="qlt-link" data-hecho>Ya le hice el mantenimiento hoy</button> · <button type="button" class="qlt-link" data-borrar>Borrar mis respuestas</button></p>';
    res.hidden = false;
  }

  /* --- .ics -------------------------------------------------------------- */
  function icsEsc(s) { return String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n'); }
  function plegar(linea) {
    // Líneas de máximo 75 octetos (RFC 5545), sin partir un carácter UTF-8.
    var out = [], actual = '', bytes = 0, lim = 75;
    for (var i = 0; i < linea.length; i++) {
      var ch = linea[i];
      var cp = linea.codePointAt(i);
      if (cp > 0xffff) { ch = linea.slice(i, i + 2); i++; }
      var b = cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
      if (bytes + b > lim) { out.push(actual); actual = ' '; bytes = 1; lim = 75; }
      actual += ch; bytes += b;
    }
    out.push(actual);
    return out.join('\r\n');
  }
  function ymd(d) { return d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0'); }
  function descargarIcs() {
    if (!ultimo || !ultimo.sig) return;
    var mo = ultimo.mo, sig = ultimo.sig, nombre = nombreCorto(mo);
    var fin = new Date(sig.fecha); fin.setDate(fin.getDate() + 1);
    var ahora = new Date();
    var stamp = ahora.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
    var desc = 'Según el checador de Emisha, a tu ' + nombre + ' le toca:\n' +
      sig.tareas.map(function (t) { return '- ' + t.t + ' (' + t.txt + ')'; }).join('\n') +
      '\n\nRevisa tu lista: https://www.emisha.com.mx/reparacion/mantenimiento-preventivo/que-le-toca/' +
      '\nAgenda tu mantenimiento: ' + AGENDAR + '\nWhatsApp: +52 55 7563 9255';
    var L = [
      'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Emisha//Que le toca//ES', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
      'BEGIN:VEVENT',
      'UID:qlt-' + ymd(sig.fecha) + '-' + Math.random().toString(36).slice(2, 10) + '@emisha.com.mx',
      'DTSTAMP:' + stamp,
      'DTSTART;VALUE=DATE:' + ymd(sig.fecha),
      'DTEND;VALUE=DATE:' + ymd(fin),
      'SUMMARY:' + icsEsc('Mantenimiento de mi ' + nombre),
      'DESCRIPTION:' + icsEsc(desc),
      'URL:' + AGENDAR,
      'TRANSP:TRANSPARENT',
      'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:' + icsEsc('Mantenimiento de mi ' + nombre), 'TRIGGER:PT10H', 'END:VALARM',
      'END:VEVENT', 'END:VCALENDAR'
    ];
    var txt = L.map(plegar).join('\r\n') + '\r\n';
    var blob = new Blob([txt], { type: 'text/calendar;charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'mantenimiento-' + mo.v.toLowerCase().replace(/[^a-z0-9]+/g, '-') + '.ics';
    document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }
  window.__qltIcs = function () { return ultimo; };   // para pruebas

  /* --- Eventos ----------------------------------------------------------- */
  function actualizarMulti() {
    var mo = modeloPor(est.modelo);
    var hay = mo && mo.multi;
    abrir(multiWrap, !!hay);
    if (hay) multiLabel.textContent = '¿Tiene ' + mo.multi + '?' + (mo.m === 'bambu' ? (mo.multi === 'AMS lite' ? '' : ' (AMS, AMS 2 Pro o AMS HT)') : '');
  }
  function cambio(seguir) {
    deCampos();
    transcurrido = 0;
    guardar();
    pintar();
    if (seguir) res.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  raiz.addEventListener('change', function (e) {
    var t = e.target;
    if (t.name === 'marca') {
      est.marca = t.value; est.modelo = '';
      pintarModelos(); abrir(pasoModelo, true); abrir(pasoResto, false); res.hidden = true;
      guardar();
      pasoModelo.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      return;
    }
    if (t.name === 'modelo') {
      est.modelo = t.value;
      var mo = modeloPor(est.modelo);
      if (mo && !mo.multi) est.multi = false;
      actualizarMulti(); abrir(pasoResto, true); aCampos();
      cambio(false);
      return;
    }
    if (t.name === 'nunca' && !t.checked && fUltimo.value === '') { fUltimo.disabled = false; fUltimo.focus(); }
    cambio(false);
  });
  raiz.addEventListener('input', function (e) {
    if (e.target.matches('input[type=number]')) cambio(false);
  });
  raiz.addEventListener('click', function (e) {
    var b = e.target.closest('[data-preset]');
    if (b) { fSemana.value = b.getAttribute('data-preset'); cambio(false); aCampos(); }
  });
  raiz.addEventListener('submit', function (e) { e.preventDefault(); cambio(true); });
  res.addEventListener('click', function (e) {
    if (e.target.closest('[data-ics]')) descargarIcs();
    if (e.target.closest('[data-hecho]')) { est.nunca = false; est.ultimo = 0; est.horas = ''; aCampos(); cambio(false); }
    if (e.target.closest('[data-borrar]')) {
      try { localStorage.removeItem(LLAVE); } catch (er) {}
      est = { marca: '', modelo: '', multi: false, semana: 10, compro: 6, ultimo: '', nunca: true, horas: '', abr: false, vol: false, tpu: false, regresa: false };
      pintarMarcas(); abrir(pasoModelo, false); abrir(pasoResto, false); res.hidden = true; aCampos();
      raiz.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  });

  /* --- Arranque ---------------------------------------------------------- */
  var habia = cargar();
  pintarMarcas();
  aCampos();
  if (est.marca) { pintarModelos(); abrir(pasoModelo, true); }
  if (est.modelo && modeloPor(est.modelo)) { actualizarMulti(); abrir(pasoResto, true); pintar(); }
  raiz.classList.add('is-listo');
  if (habia && est.modelo) {
    var aviso = document.querySelector('[data-qlt-regreso]');
    if (aviso) aviso.hidden = false;
  }
})();
