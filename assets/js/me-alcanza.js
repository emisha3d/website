/* ==========================================================================
   Emisha — «¿Me alcanza un kilo?» (/me-alcanza-un-kilo/)
   Herramienta libre para makers:
     1. Cuántas piezas salen de un kilo (y cuántos kg para M piezas).
     2. Cuánto filamento queda en un carrete pesado en la báscula de cocina.
   Todo se calcula en el navegador. El motor del cotizador (cotizador.js) solo
   se carga si la persona sube un STL/3MF, para sacar los gramos de la pieza.
   ========================================================================== */
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  if (!$('ka-gramos')) return;

  /* Densidad en g/cm³ por material. */
  var DENSIDAD = { pla: 1.24, petg: 1.27, abs: 1.04, asa: 1.07, tpu: 1.21 };
  var NOMBRE = { pla: 'PLA', petg: 'PETG', abs: 'ABS', asa: 'ASA', tpu: 'TPU' };
  /* Sección de un filamento de 1.75 mm: π · (0.0875 cm)² ≈ 0.02405 cm².
     Un metro son 100 cm de largo → 2.405 cm³ por metro.                   */
  var CM3_POR_METRO = Math.PI * 0.0875 * 0.0875 * 100;

  /* Peso aproximado del carrete vacío, en gramos. La misma lista va como
     tabla estática en el HTML (sección de preguntas): si cambias una, cambia
     la otra. Son medidas de la comunidad y de los fabricantes, no exactas. */
  var CARRETES = {
    'emisha':          130,   // Hrvoje 2026-12-04: pesa 115–150 g
    'bambu-plastico':  250,
    'bambu-carton':    190,
    'creality':        140,
    'esun-plastico':   240,
    'esun-carton':     145,
    'sunlu-plastico':  220,
    'sunlu-ligero':    140,
    'elegoo':          155,
    'polymaker':       140,
    'anycubic':        170,
    'generico-plastico': 220,
    'generico-carton': 150
  };

  /* Liga a /filamentos/: mismo precio que la calculadora («desde $249 el kg»). */
  var PRECIO_EMISHA_KG = 249;

  function num(id) {
    var el = $(id);
    if (!el) return NaN;
    var v = parseFloat(String(el.value).replace(',', '.'));
    return isFinite(v) && v >= 0 ? v : NaN;
  }
  function entero(n) { return Math.round(n).toLocaleString('es-MX'); }
  function dec(n, d) {
    return n.toLocaleString('es-MX', { minimumFractionDigits: d, maximumFractionDigits: d });
  }
  function kg(gramos) {
    return (gramos / 1000).toLocaleString('es-MX', { maximumFractionDigits: 2 }) + ' kg';
  }
  function metros(gramos, mat) {
    return gramos / (DENSIDAD[mat] * CM3_POR_METRO);
  }

  /* ============================================================ cálculo */
  function calcular() {
    var mat    = $('ka-material').value;
    var g      = num('ka-gramos');
    var cant   = Math.max(1, Math.floor(num('ka-cantidad') || 1));
    var merma  = (num('ka-merma') || 0) / 100;

    /* ---- 1. piezas por kilo ---- */
    var porPieza = g * (1 + merma);          // lo que se gasta de verdad
    var ok = g > 0;
    $('ka-res-vacio').hidden = ok;
    $('ka-res').hidden = !ok;
    var necesario = 0;
    if (ok) {
      var n = Math.floor(1000 / porPieza);
      necesario = porPieza * cant;
      $('ka-n').textContent = entero(n);
      $('ka-n-txt').textContent = n === 1 ? 'pieza' : 'piezas';
      $('ka-pieza-real').textContent = dec(porPieza, 1) + ' g';
      $('ka-merma-txt').textContent = Math.round(merma * 100) + ' %';
      $('ka-metros-pieza').textContent = dec(metros(porPieza, mat), 1) + ' m';
      $('ka-para').textContent = 'Para ' + entero(cant) + (cant === 1 ? ' pieza' : ' piezas') + ' necesitas';
      $('ka-necesario').textContent = kg(necesario);
      $('ka-necesario-g').textContent = entero(necesario) + ' g';
      var comprar = Math.max(1, Math.ceil(necesario / 1000 - 1e-9));
      $('ka-comprar').textContent = comprar + ' kg';
      $('ka-sobra').textContent = entero(comprar * 1000 - necesario) + ' g';
      $('ka-n0').hidden = n >= 1;
    }

    /* ---- 2. lo que queda en el carrete ---- */
    var tipo = $('ka-carrete').value;
    var esOtro = tipo === 'otro';
    $('ka-vacio-campo').hidden = !esOtro;
    var vacio = esOtro ? num('ka-vacio') : CARRETES[tipo];
    $('ka-vacio-dato').textContent = esOtro
      ? (isFinite(vacio) ? entero(vacio) + ' g (el que tú pesaste)' : '—')
      : '~' + entero(vacio) + ' g';
    var bascula = num('ka-bascula');
    var hayBascula = bascula > 0 && isFinite(vacio);
    $('ka-q').hidden = !hayBascula;
    $('ka-q-vacio').hidden = hayBascula;
    if (!hayBascula) return;

    var queda = bascula - vacio;
    var cero = queda <= 0;
    $('ka-q-cero').hidden = !cero;
    $('ka-q-datos').hidden = cero;
    if (cero) return;

    $('ka-queda').textContent = entero(queda) + ' g';
    $('ka-queda-m').textContent = entero(metros(queda, mat)) + ' m de ' + NOMBRE[mat] + ' de 1.75 mm';

    var veredicto = $('ka-veredicto');
    if (!ok) {
      veredicto.hidden = true;
      return;
    }
    veredicto.hidden = false;
    var salen = Math.floor(queda / porPieza);
    var piezasTxt = cant === 1 ? 'tu pieza' : 'tus ' + entero(cant) + ' piezas';
    if (queda >= necesario) {
      veredicto.className = 'ka-veredicto ka-veredicto--si';
      veredicto.innerHTML = '<strong>Sí alcanza</strong> para ' + piezasTxt +
        '. Te sobran unos ' + entero(queda - necesario) + ' g' +
        (salen > cant ? ' (con lo que queda salen ' + entero(salen) + ' en total)' : '') + '.';
    } else {
      var falta = necesario - queda;
      veredicto.className = 'ka-veredicto ka-veredicto--no';
      veredicto.innerHTML = '<strong>Te faltan ' + entero(falta) + ' g</strong> para ' + piezasTxt +
        '. Con lo que queda salen ' + entero(salen) + (salen === 1 ? ' pieza' : ' piezas') +
        '. <a href="/filamentos/">Pide ' + Math.ceil(falta / 1000) + ' kg más</a> (desde $' + PRECIO_EMISHA_KG + ' el kg).';
    }
    var margen = $('ka-justo');
    margen.hidden = !(queda >= necesario && queda - necesario < 30);
  }

  ['ka-material', 'ka-gramos', 'ka-cantidad', 'ka-merma',
   'ka-carrete', 'ka-vacio', 'ka-bascula'].forEach(function (id) {
    var el = $(id);
    if (!el) return;
    el.addEventListener('input', calcular);
    el.addEventListener('change', calcular);
  });

  /* ============================================= archivo → gramos (opcional) */
  var archivo = $('ka-archivo');
  var estado = $('ka-archivo-estado');
  var ultimo = null;                // { volumenMm3, areaMm2, gramosSlicer, nombre }
  var motor = null;

  function cargarMotor() {
    if (window.__emishaQuote) return Promise.resolve(window.__emishaQuote);
    if (motor) return motor;
    motor = new Promise(function (ok, mal) {
      var s = document.createElement('script');
      s.src = archivo.getAttribute('data-motor');
      s.onload = function () {
        window.__emishaQuote ? ok(window.__emishaQuote) : mal(new Error('sin motor'));
      };
      s.onerror = function () { motor = null; mal(new Error('no cargó')); };
      document.head.appendChild(s);
    });
    return motor;
  }

  /* Mismo modelo que el cotizador: cascarón real (área × pared) + relleno
     de lo que queda adentro, por la densidad del material. */
  function gramosDeMalla(info, mat, relleno, paredMm) {
    var volCm3 = info.volumenMm3 / 1000;
    var cascaron = Math.min(volCm3, info.areaMm2 * paredMm / 1000);
    var cm3 = cascaron + Math.max(0, volCm3 - cascaron) * relleno;
    return cm3 * DENSIDAD[mat];
  }

  function ponerGramosDeArchivo() {
    if (!ultimo) return;
    var mat = $('ka-material').value;
    var g;
    if (ultimo.gramosSlicer > 0) {
      g = ultimo.gramosSlicer;
      estado.innerHTML = '<strong>' + ultimo.nombre + '</strong>: viene laminado, ' +
        'usamos los <strong>' + dec(g, 1) + ' g</strong> que dice tu rebanador ' +
        '(todo el proyecto, con soportes).';
    } else {
      var relleno = parseFloat($('ka-relleno').value);
      g = gramosDeMalla(ultimo, mat, relleno, ultimo.paredMm);
      estado.innerHTML = '<strong>' + ultimo.nombre + '</strong>: unos <strong>' +
        dec(g, 1) + ' g</strong> en ' + NOMBRE[mat] + ' con ' + Math.round(relleno * 100) +
        ' % de relleno, sin soportes. Es un estimado: tu rebanador te da el número exacto.';
    }
    $('ka-gramos').value = (Math.round(g * 10) / 10).toString();
    calcular();
  }

  if (archivo) {
    archivo.addEventListener('change', function () {
      var f = archivo.files && archivo.files[0];
      archivo.value = '';
      if (!f) return;
      var ext = (f.name.split('.').pop() || '').toLowerCase();
      if (ext !== 'stl' && ext !== '3mf') {
        estado.textContent = 'Solo leemos archivos STL o 3MF.';
        return;
      }
      estado.textContent = 'Leyendo ' + f.name + '…';
      var nombre = f.name.replace(/[<>&"]/g, '');
      Promise.all([cargarMotor(), f.arrayBuffer()])
        .then(function (r) {
          var Q = r[0], buf = r[1];
          if (ext === 'stl') {
            var tri = new Float64Array(Q.parseSTL(buf));
            return { Q: Q, volumenMm3: Q.volumen(tri), areaMm2: Q.area(tri), gramosSlicer: 0 };
          }
          return Q.parse3MF(buf).then(function (m) {
            var area = 0;
            (m.partes || []).forEach(function (p) { area += Q.area(p.malla); });
            return { Q: Q, volumenMm3: m.volumenMm3, areaMm2: area, gramosSlicer: m.gramosSlicer || 0 };
          });
        })
        .then(function (info) {
          if (!(info.volumenMm3 > 0)) throw new Error('vacío');
          ultimo = {
            nombre: nombre, volumenMm3: info.volumenMm3, areaMm2: info.areaMm2,
            gramosSlicer: info.gramosSlicer,
            paredMm: (info.Q.config && info.Q.config.paredMm) || 1.2
          };
          $('ka-relleno-campo').hidden = ultimo.gramosSlicer > 0;
          ponerGramosDeArchivo();
        })
        .catch(function () {
          estado.textContent = 'No pudimos leer ese archivo. Escribe los gramos a mano: ' +
            'tu rebanador los da antes de imprimir.';
        });
    });
    /* Si escribe los gramos a mano, manda su número, no el del archivo. */
    $('ka-gramos').addEventListener('input', function () {
      if (ultimo) { ultimo = null; estado.textContent = ''; $('ka-relleno-campo').hidden = true; }
    });
    $('ka-relleno').addEventListener('change', ponerGramosDeArchivo);
    $('ka-material').addEventListener('change', function () {
      if (ultimo && !(ultimo.gramosSlicer > 0)) ponerGramosDeArchivo();
    });
  }

  /* Prueba rápida desde la consola. */
  window.__emishaKilo = { DENSIDAD: DENSIDAD, CARRETES: CARRETES, metros: metros, calcular: calcular };

  calcular();
})();
