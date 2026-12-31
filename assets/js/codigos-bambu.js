/* ==========================================================================
   Emisha — buscador de códigos de error de Bambu Lab (/reparacion/codigos/)
   Los datos (site/assets/data/codigos-bambu.json) salen de
   herramientas/gen-codigos-bambu.py con la lista pública de Bambu Lab. Se
   bajan solo cuando alguien va a buscar. ?codigo=0300-8008 abre directo.
   ========================================================================== */
(function () {
  'use strict';
  var form = document.getElementById('cb-form');
  var input = document.getElementById('cb-codigo');
  var modelo = document.getElementById('cb-modelo');
  var salida = document.getElementById('cb-resultado');
  if (!form || !input || !salida) return;

  var DATOS_URL = '/assets/data/codigos-bambu.json';
  var WA = '525575639255';
  var NIVEL = {
    tu: ['pill pill--brand pill--dot', 'Puedes intentarlo tú'],
    mixto: ['pill pill--brand pill--dot', 'Intenta esto primero'],
    taller: ['pill pill--accent pill--dot', 'Normalmente es de taller'],
    aviso: ['pill pill--dot', 'Es un aviso, no una falla']
  };
  // Si el código no está en la lista: guía según el módulo.
  var TIPO_POR_MODULO = { '03': 'general', '05': 'placa_principal', '07': 'ams_carga', '12': 'ams_carga',
    '18': 'ams_carga', '0C': 'vision', '10': 'archivo', '29': 'filtro' };
  var MODELOS = {};
  if (modelo) for (var i = 0; i < modelo.options.length; i++) {
    if (modelo.options[i].value) MODELOS[modelo.options[i].value] = modelo.options[i].text;
  }

  var datos = null, cargando = null, ultimo = '';

  function cargar() {
    if (datos) return Promise.resolve(datos);
    if (!cargando) {
      cargando = fetch(DATOS_URL).then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      }).then(function (d) {
        d.porClave = {};
        d.tipos.forEach(function (t, i) { d.porClave[t.k] = i; });
        datos = d;
        return d;
      }).catch(function (e) { cargando = null; throw e; });
    }
    return cargando;
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // «HMS_0300_0100_0001_0002», «0300 8008», «03008008», «0300-8008» → hex en mayúsculas.
  function normalizar(v) {
    v = String(v || '').toUpperCase().replace(/HMS/g, '');
    v = v.replace(/O/g, '0'); // la letra O en lugar del cero
    return v.replace(/[^0-9A-F]/g, '');
  }

  function formato(c) { return c.replace(/(.{4})(?=.)/g, '$1-'); }

  function unidad(c) {
    var m = c.slice(0, 2), u = parseInt(c.slice(2, 4), 16), L = 'ABCDEFGH';
    if (m === '07' || m === '12') {
      if (c.slice(2, 4) === 'FF') return 'Carrete externo';
      if (u >= 0 && u < 8) return (m === '12' ? 'AMS lite ' : 'AMS ') + L[u];
    }
    if (m === '18') {
      if (c.slice(2, 4) === 'FF') return 'Carrete externo';
      if (u >= 0 && u < 8) return 'AMS HT ' + L[u];
      if (u >= 0x80 && u < 0x88) return 'AMS HT ' + L[u - 0x80];
    }
    return '';
  }

  function buscar(c) {
    if (c.length === 16 && datos.h[c]) return { code: c, d: datos.h[c] };
    if (c.length === 8 && datos.e[c]) return { code: c, d: datos.e[c] };
    return null;
  }

  function sugerencias(c) {
    var out = [], vistos = {};
    function add(code, d) { if (!vistos[code] && out.length < 8) { vistos[code] = 1; out.push({ code: code, d: d }); } }
    var k;
    if (c.length === 4) { // «8008»: errores que terminan así
      for (k in datos.e) if (k.slice(4) === c) add(k, datos.e[k]);
    }
    if (c.length >= 4) {
      for (k in datos.e) if (k.indexOf(c) === 0) add(k, datos.e[k]);
      for (k in datos.h) if (k.indexOf(c) === 0) add(k, datos.h[k]);
    }
    return out;
  }

  function texto(d) { return d[0] >= 0 ? datos.t[d[0]] : ''; }

  function enlaceWA(code, msg) {
    var m = MODELOS[modelo && modelo.value] ;
    var t = 'Hola, mi Bambu Lab' + (m ? ' ' + m : '') + ' marca el código ' + formato(code) + (msg ? ': «' + msg + '»' : '') + '.';
    return 'https://wa.me/' + WA + '?text=' + encodeURIComponent(t);
  }

  function ctas(code, msg, tipoK) {
    var h = '<div class="cb-cta">' +
      '<a class="btn btn--accent" href="/reparacion/">Agendar reparación</a>' +
      '<a class="btn btn--ghost" href="' + esc(enlaceWA(code, msg)) + '" target="_blank" rel="noopener">Preguntar por WhatsApp</a>';
    var m = modelo && modelo.value;
    var esAms = /^ams_/.test(tipoK) || /^(07|12|18)/.test(code);
    if (esAms) h += '<a class="btn btn--ghost" href="/reparacion/ams/">Reparación de AMS</a>';
    if (m && MODELOS[m]) h += '<a class="btn btn--ghost" href="/reparacion/' + esc(m) + '/">Reparación de ' + esc(MODELOS[m]) + '</a>';
    return h + '</div>';
  }

  function tarjeta(code, d, exacto) {
    var tipo = datos.tipos[d[1]];
    var msg = texto(d);
    var mod = datos.mod[code.slice(0, 2)] || 'Módulo desconocido';
    var uni = unidad(code);
    var niv = NIVEL[tipo.nivel] || NIVEL.mixto;
    var pagExacta = exacto && datos.x[code];
    var pag = pagExacta || tipo.pag;
    var h = '<article class="card cb-card">';
    h += '<div class="cb-card__top"><span class="cb-card__code">' + esc(formato(code)) + '</span>' +
      '<span class="' + niv[0] + '">' + esc(niv[1]) + '</span></div>';
    h += '<p class="cb-card__mod"><strong>' + esc(tipo.n) + '</strong> · ' + esc(mod) + (uni ? ' · ' + esc(uni) : '') + '</p>';
    if (!exacto) {
      h += '<p class="muted" style="margin-top:10px">No encontramos ese código exacto en la lista de Bambu Lab. Revisa que esté completo; mientras, esta es la guía para esa parte de la impresora.</p>';
    } else if (msg) {
      h += '<blockquote class="cb-msg"><p>«' + esc(msg) + '»</p><cite>Mensaje de Bambu Lab</cite></blockquote>';
    } else {
      h += '<p class="muted" style="margin-top:10px">Bambu Lab no publica texto para este código. Abajo va nuestra guía para esa parte de la impresora.</p>';
    }
    if (pag && datos.pag[pag]) {
      h += '<a class="cb-pagina" href="/reparacion/fallas/' + esc(pag) + '/"><small>' +
        (pagExacta ? 'Tenemos una guía para este código' : 'Guía relacionada') + '</small><strong>' +
        esc(datos.pag[pag]) + ' →</strong></a>';
    }
    h += '<div class="cb-guia"><h3>Qué hacer</h3><p class="cb-guia__de">Nuestra guía, desde el taller</p><ol>';
    tipo.pasos.forEach(function (p) { h += '<li>' + esc(p) + '</li>'; });
    h += '</ol><p class="cb-taller">' + esc(tipo.taller) + '</p></div>';
    h += ctas(code, exacto ? msg : '', tipo.k);
    return h + '</article>';
  }

  function tarjetaModulo(code) {
    var k = TIPO_POR_MODULO[code.slice(0, 2)];
    if (!k || datos.porClave[k] == null) return null;
    return tarjeta(code, [-1, datos.porClave[k]], false);
  }

  function listaSug(sug, titulo) {
    var h = '<div class="card cb-card"><p><strong>' + esc(titulo) + '</strong></p><ul class="cb-sug">';
    sug.forEach(function (s) {
      h += '<li><button type="button" data-codigo="' + esc(s.code) + '"><code>' + esc(formato(s.code)) + '</code>' +
        esc(texto(s.d) || datos.tipos[s.d[1]].n) + '</button></li>';
    });
    return h + '</ul></div>';
  }

  function actualizarURL(c) {
    try {
      var u = new URL(location.href);
      if (c) u.searchParams.set('codigo', formato(c)); else u.searchParams.delete('codigo');
      if (u.href !== location.href) history.replaceState(null, '', u.pathname + u.search + u.hash);
    } catch (e) { /* navegador viejo */ }
  }

  function pintar(desdeEnvio) {
    var c = normalizar(input.value);
    actualizarURL(c);
    if (!c) { salida.innerHTML = ''; ultimo = ''; return; }
    if (c + '|' + (modelo && modelo.value) === ultimo && !desdeEnvio) return;
    ultimo = c + '|' + (modelo && modelo.value);
    cargar().then(function () {
      if (normalizar(input.value) !== c) return; // ya escribió otra cosa
      var r = buscar(c);
      if (r) { salida.innerHTML = tarjeta(r.code, r.d, true); return; }
      if (c.length < 4 && !desdeEnvio) { salida.innerHTML = ''; return; }
      var sug = c.length < 16 ? sugerencias(c) : [];
      if (sug.length === 1 && (c.length >= 8 || c.length === 4)) { salida.innerHTML = tarjeta(sug[0].code, sug[0].d, true); return; }
      if (sug.length) {
        salida.innerHTML = listaSug(sug, c.length === 4 ? '¿Es alguno de estos?' : 'Sigue escribiendo o elige uno:');
        return;
      }
      if (c.length === 8 || c.length === 16) {
        var t = tarjetaModulo(c);
        if (t) { salida.innerHTML = t; return; }
      }
      if (desdeEnvio || c.length >= 8) {
        salida.innerHTML = '<div class="card cb-card"><p><strong>No encontramos ese código.</strong></p>' +
          '<p class="muted" style="margin-top:6px">Los códigos de Bambu Lab tienen 8 dígitos (como 0300-8008) o 16 (como 0300-0100-0001-0002). Revisa que esté completo, o mándanos foto de la pantalla.</p>' +
          ctas(c, '', '') + '</div>';
      } else {
        salida.innerHTML = '';
      }
    }).catch(function () {
      salida.innerHTML = '<div class="card cb-card"><p><strong>No pudimos cargar la lista de códigos.</strong></p>' +
        '<p class="muted" style="margin-top:6px">Revisa tu conexión y vuelve a intentar, o mándanos el código por WhatsApp.</p>' +
        ctas(c, '', '') + '</div>';
    });
  }

  var espera;
  input.addEventListener('input', function () {
    clearTimeout(espera);
    espera = setTimeout(function () { pintar(false); }, 180);
  });
  input.addEventListener('focus', function () { cargar().catch(function () {}); }, { once: true });
  if (modelo) modelo.addEventListener('change', function () { ultimo = ''; pintar(false); });
  form.addEventListener('submit', function (e) { e.preventDefault(); pintar(true); });
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-codigo]');
    if (!b || b.tagName !== 'BUTTON') return;
    input.value = formato(normalizar(b.getAttribute('data-codigo')));
    pintar(true);
    salida.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  });

  var inicial = new URLSearchParams(location.search).get('codigo');
  if (inicial) { input.value = inicial; pintar(true); }
})();
