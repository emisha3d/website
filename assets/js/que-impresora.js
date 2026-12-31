/* Test «¿Qué impresora 3D comprar?» (/que-impresora-comprar/).
   Siete preguntas, una por pantalla. Las respuestas viven en el hash de la URL
   (#u=func&t=med&c=no&p=2&e=1&s=abi&m=pla) para que el resultado se pueda
   mandar por WhatsApp y abrir tal cual. Sin red, sin cookies.

   Precios nuevos: aproximados, revisados el 2026-12-04 (tiendas oficiales
   en México y tiendas grandes); cambian seguido. Precios de renta: los de
   /renta/ (antes de IVA). Si cambian allá, se cambian aquí en RENTA. */
(function () {
  'use strict';

  var raiz = document.querySelector('[data-quiz]');
  if (!raiz) return;

  /* ---------------------------------------------------------------- renta */
  // Mismas claves y precios por día que MAQUINAS en renta.js.
  var RENTA = {
    'A1':           { nombre: 'Bambu Lab A1',        dia: 350 },
    'A2L':          { nombre: 'Bambu Lab A2L',       dia: 520 },
    'P1S':          { nombre: 'Bambu Lab P1S',       dia: 650 },
    'P3C':          { nombre: 'Bambu Lab P3C',       dia: 1100 },
    'Snapmaker U1': { nombre: 'Snapmaker U1',        dia: 1200 },
    'X1 Carbon':    { nombre: 'Bambu Lab X1 Carbon', dia: 1200 },
    'H2S':          { nombre: 'Bambu Lab H2S',       dia: 1600 },
    'H3C':          { nombre: 'Bambu Lab H3C',       dia: 2400 },
    'Orange Storm': { nombre: 'Elegoo OrangeStorm Giga', dia: 4000, enTaller: true }
  };

  /* -------------------------------------------------------------- modelos
     vol: lado útil aproximado en cm (el menor de X/Y).
     cerrada: cámara cerrada de fábrica.
     color: 0 = no, 1 = con accesorio (AMS lite, CFS, ACE), 1.5 = dos boquillas, 2 = multicolor de verdad
            (varias boquillas o cambio de herramienta, poco desperdicio).
     mat: 1 = PLA/PETG/TPU, 2 = + ABS/ASA, 3 = + fibra de carbono / nylon.
     facil: 0–2, qué tan poco hay que pelearse con ella al empezar.
     precio: aprox. de la impresora sola; precioColor: con su sistema de color.
     renta: clave de RENTA; rentaIgual: es el mismo modelo (no uno parecido).  */
  var M = {
    a1mini: { n: 'Bambu Lab A1 mini', foto: 'a1-mini', vol: 18, cerrada: false, color: 1, mat: 1, facil: 2,
      precio: 5100, precioColor: 9500, txtPrecio: 'aprox. $5,100 · con AMS lite súmale unos $4,000–5,400',
      por: 'Se saca de la caja, se calibra sola y a la hora ya imprime bien. Su único límite es el tamaño: 18 cm por lado.',
      renta: 'A1', rentaIgual: false },
    a1: { n: 'Bambu Lab A1', foto: 'a1', vol: 25.6, cerrada: false, color: 1, mat: 1, facil: 2,
      precio: 7300, precioColor: 11600, txtPrecio: 'aprox. $7,300 · Combo con AMS lite aprox. $11,600',
      por: 'La que más recomendamos como única impresora de la casa: buen tamaño, sencilla y el hotend se cambia en un minuto.',
      renta: 'A1', rentaIgual: true },
    a2l: { n: 'Bambu Lab A2L', foto: 'a2l', vol: 32, cerrada: false, color: 1, mat: 1, facil: 2,
      precio: 11400, precioColor: 15500, txtPrecio: 'aprox. $11,400 · con AMS lite sube unos $4,000',
      por: 'La receta de la A1 con cama de 33 × 32 cm: cascos, macetas y piezas de cosplay sin pagar cámara cerrada.',
      renta: 'A2L', rentaIgual: true },
    p2s: { n: 'Bambu Lab P2S', foto: 'p2s', vol: 25.6, cerrada: true, color: 1, mat: 2, facil: 2,
      precio: 14000, precioColor: 20000, txtPrecio: 'aprox. $14,000 · Combo con AMS aprox. $20,000',
      por: 'Cerrada y CoreXY: ABS y ASA sin esquinas levantadas y jornadas largas sin quejarse. La sucesora de la P1S.',
      renta: 'P1S', rentaIgual: false },
    x2d: { n: 'Bambu Lab X2D', foto: 'x2d', vol: 25.6, cerrada: true, color: 1.5, mat: 3, facil: 2,
      precio: 19000, precioColor: 26000, txtPrecio: 'desde aprox. $19,000 en la tienda oficial; con AMS, más',
      por: 'Cámara calentada y dos hotends: materiales técnicos y fibra de carbono con el equipo que menos te pide.',
      renta: 'X1 Carbon', rentaIgual: false },
    h2s: { n: 'Bambu Lab H2S', foto: 'h2s', vol: 34, cerrada: true, color: 1, mat: 3, facil: 2,
      precio: 34500, precioColor: 37600, txtPrecio: 'aprox. $34,500 · Combo con AMS 2 Pro aprox. $37,600',
      por: 'Cerrada, rápida y grande (34 × 32 cm): piezas funcionales grandes y producción en serie.',
      renta: 'H2S', rentaIgual: true },
    h2d: { n: 'Bambu Lab H2D', foto: 'h2d', vol: 32, cerrada: true, color: 1.5, mat: 3, facil: 1,
      precio: 44500, precioColor: 49000, txtPrecio: 'aprox. $44,500 · Combo aprox. $49,000',
      por: 'Doble boquilla: soporte soluble o dos materiales sin purgas eternas. Máquina para negocio, no para empezar.',
      renta: 'H2S', rentaIgual: false },
    h2c: { n: 'Bambu Lab H2C', foto: 'h2c', vol: 32, cerrada: true, color: 2, mat: 3, facil: 1,
      precio: 63000, precioColor: 63000, txtPrecio: 'Combo aprox. $63,000',
      por: 'Cambia entre varios hotends en lugar de purgar: multicolor y multimaterial con muy poco desperdicio.',
      renta: 'H2S', rentaIgual: false },
    u1: { n: 'Snapmaker U1', foto: 'snapmaker-u1', vol: 27, cerrada: false, color: 2, mat: 2, facil: 1,
      precio: 29000, precioColor: 29000, txtPrecio: 'aprox. $26,000–33,000',
      por: 'Cuatro cabezales que se intercambian: multicolor rápido y casi sin desperdicio de purga.',
      renta: 'Snapmaker U1', rentaIgual: true },
    ender: { n: 'Creality Ender-3 V3 SE', foto: 'creality-ender-3-v3', vol: 22, cerrada: false, color: 0, mat: 1, facil: 1,
      precio: 4300, precioColor: 4300, txtPrecio: 'aprox. $4,000–4,700',
      por: 'La más barata de la lista para aprender en serio. Pide un poco más de ajuste que una A1.',
      renta: 'A1', rentaIgual: false },
    hi: { n: 'Creality Hi Combo', foto: 'creality-hi', vol: 26, cerrada: false, color: 1, mat: 1, facil: 1,
      precio: 6600, precioColor: 6600, txtPrecio: 'Combo con CFS lite aprox. $6,600',
      por: 'Cama de 26 cm y multicolor incluido por poco dinero. Buena entrada si el color es lo tuyo.',
      renta: 'A1', rentaIgual: false },
    k1c: { n: 'Creality K1C', foto: 'creality-k1', vol: 22, cerrada: true, color: 1, mat: 3, facil: 1,
      precio: 9000, precioColor: 15000, txtPrecio: 'aprox. $8,500–9,500',
      por: 'La cerrada más económica que aguanta fibra de carbono. Cama más chica (22 cm).',
      renta: 'P1S', rentaIgual: false },
    k2: { n: 'Creality K2 Plus Combo', foto: 'creality-k2', vol: 35, cerrada: true, color: 1, mat: 3, facil: 1,
      precio: 30700, precioColor: 30700, txtPrecio: 'Combo con CFS aprox. $30,700 (K2 Pro Combo, 30 cm, aprox. $23,500)',
      por: 'Cerrada, cámara calentada y 35 cm por lado con multicolor incluido. Mucho volumen por el precio.',
      renta: 'H2S', rentaIgual: false },
    kobra3: { n: 'Anycubic Kobra 3 V2 Combo', foto: 'anycubic-kobra-3', vol: 25, cerrada: false, color: 1, mat: 1, facil: 1,
      precio: 9000, precioColor: 13300, txtPrecio: 'Combo con ACE Pro aprox. $13,300',
      por: 'Abierta de 25 cm con ACE Pro, que además seca el filamento mientras imprime.',
      renta: 'A1', rentaIgual: false },
    kobras1: { n: 'Anycubic Kobra S1 Combo', foto: 'anycubic-kobra-s1', vol: 25, cerrada: true, color: 1, mat: 2, facil: 1,
      precio: 19700, precioColor: 19700, txtPrecio: 'Combo con ACE Pro aprox. $19,700',
      por: 'Cerrada CoreXY con multicolor y secado de filamento en el mismo combo.',
      renta: 'P1S', rentaIgual: false },
    giga: { n: 'Elegoo OrangeStorm Giga', foto: 'elegoo-orangestorm-giga', vol: 80, cerrada: false, color: 0, mat: 1, facil: 0,
      precio: 55000, precioColor: 55000, txtPrecio: 'no se vende oficial aquí; importada, más de $55,000',
      por: 'Casi un metro de alto de impresión: para la pieza que no se puede partir en pedazos.',
      renta: 'Orange Storm', rentaIgual: true }
  };

  /* ------------------------------------------------------------ preguntas */
  var PREGUNTAS = [
    { k: 'u', t: '¿Qué quieres imprimir sobre todo?', ops: [
      ['fig', 'Figuras y miniaturas', 'detalle fino, piezas chicas'],
      ['func', 'Piezas funcionales', 'refacciones, soportes, organizadores'],
      ['gde', 'Cosplay y cosas grandes', 'cascos, armaduras, macetas'],
      ['color', 'Cosas a varios colores', 'letreros, llaveros, regalos'],
      ['ing', 'Ingeniería', 'piezas que aguantan calor, golpes o sol']
    ] },
    { k: 't', t: '¿Qué tan grande es lo más grande que quieres imprimir de una sola pieza?', ops: [
      ['ch', 'Chico', 'cabe en la palma de la mano, hasta ~15 cm'],
      ['med', 'Mediano', 'hasta ~25 cm, como una caja de zapatos'],
      ['gde', 'Grande', 'hasta ~35 cm, como un casco'],
      ['xl', 'Enorme', 'medio metro o más, de una sola pieza']
    ] },
    { k: 'c', t: '¿Quieres imprimir a varios colores?', ops: [
      ['no', 'No, un color a la vez', 'pinto o cambio el rollo a mano'],
      ['av', 'De vez en cuando', 'me gustaría poder hacerlo'],
      ['si', 'Sí, casi siempre', 'es lo que más voy a hacer']
    ] },
    { k: 'p', t: '¿Cuánto quieres gastar en la impresora?', ops: [
      ['1', 'Hasta $6,000', ''],
      ['2', '$6,000 a $12,000', ''],
      ['3', '$12,000 a $25,000', ''],
      ['4', '$25,000 a $45,000', ''],
      ['5', 'Más de $45,000', 'es para negocio']
    ] },
    { k: 'e', t: '¿Es tu primera impresora 3D?', ops: [
      ['1', 'Sí, es la primera', 'quiero que funcione sin pelearme'],
      ['2', 'Ya tengo o tuve una', 'sé nivelar y cambiar una boquilla']
    ] },
    { k: 's', t: '¿Dónde va a vivir?', ops: [
      ['abi', 'Me da igual abierta', 'un taller, un cuarto aparte'],
      ['cer', 'Mejor cerrada', 'en casa, con niños, mascotas o polvo cerca']
    ] },
    { k: 'm', t: '¿Qué materiales vas a usar?', ops: [
      ['pla', 'PLA y PETG', 'lo que imprime casi todo el mundo'],
      ['tpu', 'También flexible (TPU)', 'fundas, sellos, llantas'],
      ['abs', 'ABS o ASA', 'piezas para el coche, al sol o con calor'],
      ['cf', 'Con fibra de carbono o nylon', 'piezas técnicas']
    ] }
  ];

  var TOPE = { '1': [0, 6000], '2': [6000, 12000], '3': [12000, 25000], '4': [25000, 45000], '5': [45000, 1e9] };
  var TAM = { ch: 15, med: 22, gde: 30, xl: 50 };

  /* ------------------------------------------------------------- puntaje */
  function puntuar(r) {
    var lista = Object.keys(M).map(function (id) {
      var m = M[id], s = 0;
      var conColor = r.c !== 'no';
      var precio = (r.c === 'si' || r.u === 'color') ? m.precioColor : m.precio;
      var tope = TOPE[r.p] || TOPE['3'];
      var necesita = TAM[r.t] || 25;

      // Tamaño: lo que no cabe, no se recomienda.
      if (m.vol < necesita) s -= 60 + (necesita - m.vol) * 3;
      else s += Math.max(0, 12 - (m.vol - necesita)) ; // sin pasarse de grande
      if (r.t === 'xl') s += id === 'giga' ? 80 : -20;
      else if (id === 'giga') s -= 70;

      // Materiales.
      var reqMat = r.m === 'cf' ? 3 : r.m === 'abs' ? 2 : 1;
      if (m.mat < reqMat) s -= 45;
      if (r.m === 'abs' || r.m === 'cf') s += m.cerrada ? 12 : -25;
      if (r.m === 'tpu' && m.color === 2) s -= 2;

      // Uso.
      if (r.u === 'fig') s += (m.facil * 3) + (m.vol <= 26 ? 6 : 0);
      if (r.u === 'func') s += (m.cerrada ? 6 : 0) + m.facil * 2;
      if (r.u === 'gde') s += m.vol >= 30 ? 14 : 0;
      if (r.u === 'color') s += m.color ? 2 + m.color * 6 : -30;
      if (r.u === 'ing') s += (m.mat === 3 ? 16 : m.mat === 2 ? 6 : -15) + (m.cerrada ? 6 : 0);

      // Color.
      if (r.c === 'si') s += m.color ? m.color * 8 : -40;
      if (r.c === 'av') s += m.color >= 1 ? 4 : -8;

      // Presupuesto: pasarse duele mucho; quedarse muy abajo, poco.
      if (precio > tope[1] * 1.12) s -= 20 + Math.min(80, (precio - tope[1]) / 250);
      else if (precio >= tope[0] * 0.8) s += 14 - 6 * Math.max(0, Math.min(1, (precio - tope[0]) / (Math.min(tope[1], 90000) - tope[0])));
      else s -= Math.min(14, (tope[0] - precio) / 1500);

      // Experiencia.
      if (r.e === '1') s += m.facil * 6 - (m.facil === 0 ? 10 : 0);
      else s += m.mat * 1.5;

      // Espacio.
      if (r.s === 'cer') s += m.cerrada ? 12 : -10;

      return { id: id, s: s, precio: precio, conColor: conColor };
    });
    lista.sort(function (a, b) { return b.s - a.s; });
    return lista;
  }

  /* -------------------------------------------------- notas por respuesta */
  function avisos(r, top) {
    var m = M[top.id], v = [];
    if (r.t === 'xl' && top.id !== 'giga') v.push('Para medio metro de una sola pieza no hay impresora de escritorio: se parte en piezas y se pega, o se imprime en una de formato gigante.');
    if (r.t === 'xl' && top.id === 'giga') v.push('Si tu pieza se puede partir en dos o tres pedazos, una H2S o una A2L la resuelven a una fracción del precio.');
    if ((r.m === 'abs' || r.m === 'cf') && !m.cerrada) v.push('Ojo: ABS, ASA y fibra se imprimen mucho mejor en cámara cerrada.');
    if (r.c === 'si' && m.color === 1) v.push('El multicolor con un solo cabezal purga filamento en cada cambio: en piezas con muchos colores se va una parte a la basura.');
    var tope = TOPE[r.p] || TOPE['3'];
    if (r.s === 'cer' && !m.cerrada) v.push('En ese presupuesto no hay una cerrada buena; la cerrada más económica que recomendamos es la Creality K1C (aprox. $8,500–9,500). Una abierta en un lugar sin corrientes de aire imprime PLA y PETG igual de bien.');
    if (top.precio > tope[1] * 1.12) v.push('Con lo que quieres imprimir, lo que sirve sale de tu presupuesto. Por eso vale la pena rentarla unos días antes de decidir.');
    return v;
  }

  /* ------------------------------------------------------------- estado */
  var resp = {};
  var paso = 0;

  function leerHash() {
    var h = location.hash.replace(/^#/, ''), r = {};
    h.split('&').forEach(function (par) {
      var kv = par.split('=');
      if (kv.length === 2) r[kv[0]] = decodeURIComponent(kv[1]);
    });
    var ok = PREGUNTAS.every(function (p) {
      return p.ops.some(function (o) { return o[0] === r[p.k]; });
    });
    return ok ? r : null;
  }

  function hashDe(r) {
    return PREGUNTAS.map(function (p) { return p.k + '=' + encodeURIComponent(r[p.k]); }).join('&');
  }

  function mxn(n) { return '$' + Math.round(n).toLocaleString('es-MX'); }

  function nodo(tag, txt, cls) {
    var e = document.createElement(tag);
    if (txt) e.textContent = txt;
    if (cls) e.className = cls;
    return e;
  }

  /* ---------------------------------------------------------- pantallas */
  var caja = raiz.querySelector('[data-quiz-caja]');
  var barra = raiz.querySelector('[data-quiz-barra]');

  function pintarPregunta() {
    var p = PREGUNTAS[paso];
    caja.textContent = '';
    barra.style.width = Math.round((paso / PREGUNTAS.length) * 100) + '%';
    var cab = nodo('p', 'Pregunta ' + (paso + 1) + ' de ' + PREGUNTAS.length, 'quiz__contador');
    var h = nodo('h2', p.t, 'quiz__pregunta');
    h.tabIndex = -1;
    caja.appendChild(cab);
    caja.appendChild(h);
    var ops = nodo('div', '', 'quiz__ops');
    p.ops.forEach(function (o) {
      var b = nodo('button', '', 'quiz__op' + (resp[p.k] === o[0] ? ' is-elegida' : ''));
      b.type = 'button';
      b.appendChild(nodo('span', o[1], 'quiz__op-t'));
      if (o[2]) b.appendChild(nodo('span', o[2], 'quiz__op-s'));
      b.addEventListener('click', function () {
        resp[p.k] = o[0];
        if (paso < PREGUNTAS.length - 1) { paso++; pintarPregunta(); }
        else terminar();
      });
      ops.appendChild(b);
    });
    caja.appendChild(ops);
    if (paso > 0) {
      var atras = nodo('button', '← Atrás', 'quiz__atras');
      atras.type = 'button';
      atras.addEventListener('click', function () { paso--; pintarPregunta(); });
      caja.appendChild(atras);
    }
    if (paso > 0) h.focus({ preventScroll: true });
  }

  function terminar() {
    var h = hashDe(resp);
    if (history.replaceState) history.replaceState(null, '', '#' + h);
    else location.hash = h;
    pintarResultado(resp);
  }

  function tarjeta(item, principal, r) {
    var m = M[item.id];
    var t = nodo('article', '', 'quiz-res' + (principal ? ' quiz-res--top' : ''));
    var img = document.createElement('img');
    img.src = '/assets/img/modelos/' + m.foto + '.webp';
    img.alt = m.n; img.width = 120; img.height = 120; img.loading = 'lazy'; img.decoding = 'async';
    img.className = 'quiz-res__foto';
    t.appendChild(img);
    var tx = nodo('div', '', 'quiz-res__texto');
    tx.appendChild(nodo('span', principal ? 'La que te recomendamos' : 'Alternativa', 'quiz-res__etq'));
    tx.appendChild(nodo('h3', m.n, 'quiz-res__nombre'));
    tx.appendChild(nodo('p', m.por, 'quiz-res__por'));
    tx.appendChild(nodo('p', 'Nueva en México: ' + m.txtPrecio + '.', 'quiz-res__precio'));
    t.appendChild(tx);
    return t;
  }

  function pintarResultado(r, sinScroll) {
    var lista = puntuar(r);
    var top = lista[0];
    // Alternativas: que no sean casi la misma que la principal en la misma marca y tamaño.
    var alts = [];
    for (var i = 1; i < lista.length && alts.length < 2; i++) {
      if (lista[i].s < top.s - 45) break;
      alts.push(lista[i]);
    }
    var m = M[top.id];
    barra.style.width = '100%';
    caja.textContent = '';

    var h = nodo('h2', 'Tu impresora: ' + m.n, 'quiz__pregunta');
    h.tabIndex = -1;
    caja.appendChild(h);
    caja.appendChild(tarjeta(top, true, r));

    avisos(r, top).forEach(function (a) { caja.appendChild(nodo('p', a, 'quiz-aviso')); });

    // CTA principal: rentarla.
    var rk = RENTA[m.renta];
    if (rk) {
      var cta = nodo('div', '', 'quiz-renta');
      var titulo = rk.enTaller
        ? 'Úsala sin comprarla: réntala en el taller desde ' + mxn(rk.dia) + '/día'
        : m.rentaIgual
          ? 'Pruébala antes de comprarla: réntala desde ' + mxn(rk.dia) + '/día'
          : 'Prueba una parecida antes de comprar: la ' + rk.nombre + ' desde ' + mxn(rk.dia) + '/día';
      cta.appendChild(nodo('h3', titulo, 'quiz-renta__t'));
      var txt = rk.enTaller
        ? 'Rentamos la OrangeStorm Giga para usarla aquí en el taller: imprimes tu pieza enorme sin comprar una máquina de ese tamaño.'
        : m.rentaIgual
          ? 'Llévatela unos días, imprime lo tuyo y decide con tus propias piezas en la mano. Más IVA, mínimo 3 días, recoges en Benito Juárez.'
          : 'No rentamos la ' + m.n + ', pero la ' + rk.nombre + ' es de la misma clase: con unos días imprimiendo sabes si este tipo de máquina es para ti. Más IVA, mínimo 3 días, recoges en Benito Juárez.';
      cta.appendChild(nodo('p', txt));
      var a = nodo('a', 'Ver fechas y apartar la renta', 'btn btn--accent btn--lg');
      a.href = '/renta/?maquina=' + encodeURIComponent(m.renta) + '#rentar';
      cta.appendChild(a);
      caja.appendChild(cta);
    }

    if (alts.length) {
      caja.appendChild(nodo('h3', alts.length > 1 ? 'También te pueden servir' : 'También te puede servir', 'quiz__sub'));
      alts.forEach(function (x) { caja.appendChild(tarjeta(x, false, r)); });
    }

    caja.appendChild(nodo('p', 'Precios aproximados de diciembre de 2026; cambian seguido, sobre todo con ofertas. Revisa el precio del día antes de comprar.', 'quiz-nota'));

    // Compartir + reiniciar.
    var acc = nodo('div', '', 'quiz-acciones');
    var url = location.origin + location.pathname + '#' + hashDe(r);
    var wa = nodo('a', 'Compartir por WhatsApp', 'btn btn--primary');
    wa.href = 'https://wa.me/?text=' + encodeURIComponent('Según el test de Emisha, la impresora 3D para mí es la ' + m.n + ': ' + url);
    wa.target = '_blank'; wa.rel = 'noopener';
    acc.appendChild(wa);
    var otra = nodo('button', 'Volver a empezar', 'btn btn--ghost');
    otra.type = 'button';
    otra.addEventListener('click', function () {
      resp = {}; paso = 0;
      if (history.replaceState) history.replaceState(null, '', location.pathname);
      pintarPregunta();
    });
    acc.appendChild(otra);
    caja.appendChild(acc);

    var sec = nodo('p', '', 'quiz-secundario');
    sec.appendChild(document.createTextNode('¿Ya tienes una y falla? '));
    var rep = nodo('a', 'La revisamos en el taller'); rep.href = '/reparacion/';
    sec.appendChild(rep);
    sec.appendChild(document.createTextNode(' · ¿Quieres la explicación larga de la línea Bambu Lab? '));
    var blog = nodo('a', 'Lee la guía'); blog.href = '/blog/que-bambu-lab-comprar/';
    sec.appendChild(blog);
    caja.appendChild(sec);

    if (!sinScroll) {
      h.focus({ preventScroll: true });
      raiz.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  /* -------------------------------------------------------------- inicio */
  var desdeLink = leerHash();
  if (desdeLink) { resp = desdeLink; paso = PREGUNTAS.length - 1; pintarResultado(resp, true); }
  else pintarPregunta();

  window.addEventListener('hashchange', function () {
    var r = leerHash();
    if (r) { resp = r; pintarResultado(r); }
  });

})();
