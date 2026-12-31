/* Emisha — renta de impresoras: escoger equipo, tiempo y fecha, ver si hay
   libres, y apartar pagando en línea (anticipo del 20 % o la renta completa).

   El worker de citas (citas.emisha.com.mx, worker/reparaciones/rentas.js) es
   el que manda: calcula el precio, revisa que haya equipos libres en todas
   las fechas, aparta 2 horas y arma el link de Mercado Pago. Lo que se ve
   aquí es el mismo cálculo para enseñarlo; tocar el navegador no abarata
   nada. El depósito en garantía no se cobra en línea: el cliente solo dice
   si lo deja en efectivo o por transferencia, al recoger.

   Al volver de Mercado Pago la página trae ?apartado=<id>&t=<llave> y enseña
   el estado de la renta (y los contratos, ya llenos). */
(function () {
  'use strict';

  var WA_NUM = '525575639255';
  var API = (/^(localhost|127\.0\.0\.1)$/.test(location.hostname))
    ? 'http://localhost:8787'
    : 'https://citas.emisha.com.mx';

  /* Precios SIN IVA, en pesos (los mismos de rentas.js y de las tarjetas).
     Solo sirven mientras llega el catálogo del worker, que es el que vale. */
  var MAQUINAS = {
    // marca: el cliente no siempre sabe de quién es cada modelo.
    // amsDia/amsSemana/amsMes: AMS opcional, por AMS por impresora (mismo descuento que la renta); amsMax por impresora.
    'A1':           { marca: 'Bambu Lab', dia: 350,  semana: 1300,  mes: 3200,  deposito: 2400,  flota: 5, amsDia: 50,  amsSemana: 180, amsMes: 450, amsMax: 1 },
    'A2L':          { marca: 'Bambu Lab', dia: 520,  semana: 1900,  mes: 4800,  deposito: 3600,  flota: 1, amsDia: 50,  amsSemana: 180, amsMes: 450, amsMax: 1 },
    'P1S':          { marca: 'Bambu Lab', dia: 650,  semana: 2400,  mes: 6000,  deposito: 4500,  flota: 4, amsDia: 50,  amsSemana: 180, amsMes: 450, amsMax: 2 },
    'P3C':          { marca: 'Bambu Lab', dia: 1100, semana: 4000,  mes: 9900,  deposito: 7500,  flota: 1, amsDia: 0,   amsSemana: 0,   amsMes: 0,   amsMax: 0 },
    'Snapmaker U1': { marca: 'Snapmaker', dia: 1200, semana: 4300,  mes: 10800, deposito: 8100,  flota: 2 },
    'X1 Carbon':    { marca: 'Bambu Lab', dia: 1200, semana: 4500,  mes: 11200, deposito: 8400,  flota: 3, amsDia: 0,   amsSemana: 0,   amsMes: 0,   amsMax: 0 },
    'H2S':          { marca: 'Bambu Lab', dia: 1600, semana: 5800,  mes: 14400, deposito: 10800, flota: 2, amsDia: 100, amsSemana: 360, amsMes: 900, amsMax: 2 },
    'H3C':          { marca: 'Bambu Lab', dia: 2400, semana: 8600,  mes: 21600, deposito: 16500, flota: 1, amsDia: 0,   amsSemana: 0,   amsMes: 0,   amsMax: 0 },
    'Orange Storm': { marca: 'Elegoo', dia: 4000, semana: 14400, mes: 36000, deposito: 0,     flota: 3, enTaller: true }
  };

  var IVA = 0.16;
  var ANTICIPO = 0.20;

  var TARIFAS = {
    dia:    { dias: 1,  min: 3, max: 90, unidad: 'días',    hint: 'Mínimo 3 días. Siempre te cobramos lo más barato: desde 4 días ya cuenta como semana.' },
    semana: { dias: 7,  min: 1, max: 12, unidad: 'semanas', hint: 'Una semana equivale a unos cuatro días sueltos. Desde 3 semanas ya cuenta como mes.' },
    mes:    { dias: 30, min: 1, max: 12, unidad: 'meses',   hint: 'Un mes sale más barato que cuatro semanas sueltas.' }
  };

  var form = document.querySelector('[data-renta-form]');
  if (form && window.emishaTurnstile) window.emishaTurnstile.preparar(form).catch(function () {});
  var resumen = document.querySelector('[data-resumen]');
  if (!form || !resumen) return;

  var aviso = document.querySelector('[data-renta-aviso]');
  var campoCantidad = form.querySelector('#cantidad');
  var campoEquipos = form.querySelector('#equipos');
  var campoInicio = form.querySelector('#inicio');
  var campoAms = form.querySelector('#ams');
  var cajaAms = form.querySelector('[data-campo-ams]');
  var etiquetaUnidad = form.querySelector('[data-unidad]');
  var hintCantidad = form.querySelector('[data-hint-cantidad]');
  var cajaDisp = form.querySelector('[data-disp]');
  var cajaFechas = form.querySelector('[data-fechas-libres]');
  var botonEnviar = resumen.querySelector('[data-enviar]');
  var panelApartado = document.querySelector('[data-apartado]');
  var vitrina = form.querySelector('[data-vitrina]');

  /* --- Utilidades ------------------------------------------------------- */

  function mxn(pesos) { return '$' + Math.round(pesos).toLocaleString('es-MX'); }

  var MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio',
               'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
  var DIAS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];

  /* '2026-09-15' -> 'martes 15 de septiembre'. A mano: toLocaleDateString
     interpreta la cadena como UTC y en México adelanta un día. */
  function fechaLarga(iso, conDia) {
    var p = iso.split('-');
    var d = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2]));
    return (conDia ? DIAS[d.getUTCDay()] + ' ' : '') + (+p[2]) + ' de ' + MESES[+p[1] - 1];
  }

  function hoyMX() {
    return new Date().toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' });
  }

  function sumarDias(iso, n) {
    var p = iso.split('-');
    var d = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2]));
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  }

  function elegido(nombre, porOmision) {
    var r = form.querySelector('input[name="' + nombre + '"]:checked');
    return r ? r.value : porOmision;
  }
  function maquinaElegida() { return elegido('maquina', null); }
  // 'A1' -> 'Bambu Lab A1'
  // 'Snapmaker U1' ya trae la marca: no se repite.
  function conMarca(m) {
    var marca = MAQUINAS[m] && MAQUINAS[m].marca;
    return marca && m.indexOf(marca + ' ') !== 0 ? marca + ' ' + m : m;
  }
  function tarifaElegida() { return elegido('tarifa', 'dia'); }

  function mostrarError(clave, texto) {
    var el = form.querySelector('[data-error-' + clave + ']');
    if (!el) return;
    if (texto) { el.textContent = texto; el.hidden = false; }
    else { el.hidden = true; }
    var campo = el.closest('.renta-campo');
    if (campo) campo.classList.toggle('is-error', !!texto);
  }

  function limpiarErrores() {
    ['maquina', 'equipos', 'cantidad', 'inicio', 'nombre', 'telefono', 'correo', 'acepto']
      .forEach(function (c) { mostrarError(c, ''); });
  }

  // Todo con textContent: lo que escribió el cliente nunca entra como HTML.
  function decir(texto, tipo, enlace) {
    if (!aviso) return;
    aviso.className = 'renta-aviso renta-aviso--' + (tipo || 'error');
    aviso.textContent = texto;
    if (enlace) {
      var a = document.createElement('a');
      a.href = enlace.href; a.target = '_blank'; a.rel = 'noopener'; a.textContent = enlace.texto;
      aviso.appendChild(document.createTextNode(' '));
      aviso.appendChild(a);
    }
    aviso.hidden = false;
    aviso.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
  function callar() { if (aviso) aviso.hidden = true; }

  function nodo(tag, texto, clase) {
    var e = document.createElement(tag);
    if (texto != null) e.textContent = texto;
    if (clase) e.className = clase;
    return e;
  }

  /* --- Disponibilidad (del worker) ---------------------------------------- */

  var disp = null;            // última respuesta de /renta/disponibilidad
  var dispClave = '';
  var pidiendo = null;

  function pedirDisponibilidad() {
    var regla = TARIFAS[tarifaElegida()];
    var unidades = parseInt(campoCantidad.value, 10);
    if (!isFinite(unidades) || unidades < regla.min || unidades > regla.max) return;
    var clave = tarifaElegida() + ':' + unidades;
    if (clave === dispClave && disp) { pintarDisp(); return; }
    dispClave = clave;
    var esta = pidiendo = fetch(API + '/renta/disponibilidad?tarifa=' + tarifaElegida() + '&unidades=' + unidades, { cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) {
        if (esta !== pidiendo || !j) return;
        disp = j;
        Object.keys(j.catalogo || {}).forEach(function (k) { MAQUINAS[k] = j.catalogo[k]; });
        marcarSinEquipo();
        pintarDisp();
        pintarResumen();
      })
      .catch(function () {
        if (esta !== pidiendo) return;
        disp = null; dispClave = '';
        cajaDisp.className = 'renta-disp';
        cajaDisp.textContent = 'No pudimos revisar qué hay libre. Si sigue fallando, escríbenos por WhatsApp.';
        cajaDisp.hidden = false;
      });
  }

  // Las que no tienen ninguna para rentar no se pueden escoger.
  function marcarSinEquipo() {
    form.querySelectorAll('input[name="maquina"]').forEach(function (r) {
      var m = MAQUINAS[r.value];
      var sin = !m || !(m.flota > 0);
      r.disabled = sin;
      r.closest('.picker__item').style.opacity = sin ? '.45' : '';
      if (sin && r.checked) r.checked = false;
    });
  }

  function libresEn(m, fecha) {
    if (!disp || !disp.libres[m]) return null;
    var i = disp.fechas.indexOf(fecha);
    return i < 0 ? -1 : disp.libres[m][i];
  }

  function amsElegidos() {
    var m = MAQUINAS[maquinaElegida()];
    var n = parseInt(campoAms.value, 10);
    return m && m.amsDia && n > 0 ? Math.min(n, m.amsMax || 1) : 0;
  }

  // El AMS se ofrece solo en las que lo llevan (la U1 ya trae sus cabezales).
  var amsDe = null;
  function pintarAms() {
    var nombre = maquinaElegida();
    var m = MAQUINAS[nombre];
    var max = m && m.amsDia ? (m.amsMax || 1) : 0;
    cajaAms.hidden = !max;
    var clave = nombre + ':' + max + ':' + (m && m.amsDia);
    if (clave === amsDe) return;
    amsDe = clave;
    var antes = parseInt(campoAms.value, 10) || 0;
    campoAms.textContent = '';
    for (var i = 0; i <= max; i++) {
      var o = document.createElement('option');
      o.value = String(i);
      o.textContent = i === 0 ? 'Sin AMS' : (i === 1 ? 'Con AMS' : 'Con ' + i + ' AMS') + ' (+' + mxn(m.amsDia * i) + '/día)';
      campoAms.appendChild(o);
    }
    campoAms.value = String(Math.min(antes, max));
    form.querySelector('[data-hint-ams]').textContent = max
      ? 'Por AMS: ' + mxn(m.amsDia) + ' el día · ' + mxn(m.amsSemana) + ' la semana · ' + mxn(m.amsMes) + ' el mes' +
        (max > 1 ? '. Hasta ' + max + ' por impresora' : '') + '. Más IVA.' : '';
  }

  function equipos() {
    var n = parseInt(campoEquipos.value, 10);
    return isFinite(n) && n >= 1 ? n : 1;
  }

  function pintarDisp() {
    var m = maquinaElegida();
    cajaFechas.textContent = '';
    cajaFechas.hidden = true;
    if (!m || !disp) { cajaDisp.hidden = true; return; }
    var hay = (MAQUINAS[m] && MAQUINAS[m].flota) || 0;
    campoEquipos.max = Math.max(1, hay);
    var n = equipos();
    var f = campoInicio.value;
    var libres = f ? libresEn(m, f) : null;

    cajaDisp.hidden = false;
    if (n > hay) {
      cajaDisp.className = 'renta-disp renta-disp--no';
      cajaDisp.textContent = 'Solo tenemos ' + hay + ' ' + m + ' para rentar. Para más, escríbenos por WhatsApp.';
    } else if (f && libres === -1) {
      cajaDisp.className = 'renta-disp renta-disp--no';
      cajaDisp.textContent = 'Entregas solo de lunes a viernes o previa cita los sábados:';
    } else if (f && libres >= n) {
      cajaDisp.className = 'renta-disp renta-disp--ok';
      cajaDisp.textContent = '✓ Hay ' + (n > 1 ? n + ' ' : '') + m + ' libre' + (n > 1 ? 's' : '') + ' en tus fechas. Recoges el ' +
        fechaLarga(f, true) + ' y la devuelves el ' + fechaLarga(disp.fin[f], true) + ', de 12:00 a 18:00.';
      return;
    } else if (f) {
      cajaDisp.className = 'renta-disp renta-disp--no';
      cajaDisp.textContent = libres > 0
        ? 'En esas fechas solo queda' + (libres > 1 ? 'n ' : ' ') + libres + ' ' + m + ' libre' + (libres > 1 ? 's' : '') + '.'
        : 'No hay ' + m + ' libre en esas fechas.';
    } else {
      cajaDisp.className = 'renta-disp';
      cajaDisp.textContent = 'Escoge desde qué día. Estas fechas tienen ' + m + ' libre:';
    }
    // Las próximas fechas en las que sí alcanza, para tocarlas.
    var opciones = [];
    for (var i = 0; i < disp.fechas.length && opciones.length < 6; i++) {
      if (disp.libres[m][i] >= n) opciones.push(disp.fechas[i]);
    }
    if (!opciones.length) {
      cajaDisp.textContent += ' No vemos fechas libres en los próximos dos meses: escríbenos por WhatsApp.';
      return;
    }
    if (f && libres !== -1) cajaDisp.textContent += ' Estas fechas sí tienen:';
    opciones.forEach(function (op) {
      var b = nodo('button', fechaLarga(op, true));
      b.type = 'button';
      b.addEventListener('click', function () {
        campoInicio.value = op;
        mostrarError('inicio', '');
        pintarDisp();
      });
      cajaFechas.appendChild(b);
    });
    cajaFechas.hidden = false;
  }

  /* --- Vitrina: la foto grande de la que escogiste ----------------------- */

  var vitrinaDe = null;
  function pintarVitrina() {
    if (!vitrina) return;
    var m = maquinaElegida();
    if (!m) { vitrina.hidden = true; vitrinaDe = null; return; }
    if (m === vitrinaDe) return;
    var radio = form.querySelector('input[name="maquina"][value="' + m + '"]');
    var mini = radio && radio.closest('.picker__item').querySelector('img');
    // El texto sale de la tarjeta de esa máquina en «Qué hay disponible».
    var tarjeta = document.querySelector('[data-rentar="' + m + '"]');
    tarjeta = tarjeta && tarjeta.closest('.maquina');
    var para = tarjeta && tarjeta.querySelector('.maquina__para');
    var datos = MAQUINAS[m] || {};
    function poner() {
      var foto = vitrina.querySelector('[data-v-foto]');
      if (mini) { foto.src = mini.getAttribute('src'); foto.alt = conMarca(m); }
      vitrina.querySelector('[data-v-marca]').textContent = datos.marca || '';
      vitrina.querySelector('[data-v-nombre]').textContent = m;
      vitrina.querySelector('[data-v-para]').textContent = para ? para.textContent.trim() : '';
      var precio = vitrina.querySelector('[data-v-precio]');
      precio.textContent = '';
      var b = document.createElement('b'); b.textContent = mxn(datos.dia) + ' el día';
      precio.appendChild(b);
      precio.appendChild(document.createTextNode(' · ' + mxn(datos.semana) + ' la semana · ' + mxn(datos.mes) + ' el mes, más IVA'));
    }
    var primera = vitrina.hidden;
    vitrinaDe = m;
    if (primera) { poner(); vitrina.hidden = false; return; }
    vitrina.classList.add('is-cambiando');
    setTimeout(function () { poner(); vitrina.classList.remove('is-cambiando'); }, 180);
  }

  /* --- Cuentas ---------------------------------------------------------- */

  /* La combinación más barata de meses + semanas + días para `dias` días, por
     impresora (igual que mezcla() en rentas.js, que es la que cobra). */
  function mezcla(m, dias, ams) {
    var c = { dia: m.dia + (m.amsDia || 0) * ams, semana: m.semana + (m.amsSemana || 0) * ams, mes: m.mes + (m.amsMes || 0) * ams };
    var mejor = null;
    for (var me = 0; me <= Math.ceil(dias / 30); me++) {
      var resto = Math.max(0, dias - 30 * me);
      for (var se = 0; se <= Math.ceil(resto / 7); se++) {
        var di = Math.max(0, resto - 7 * se), pesos = me * c.mes + se * c.semana + di * c.dia;
        if (!mejor || pesos < mejor.pesos || (pesos === mejor.pesos && me + se + di < mejor.mes + mejor.semana + mejor.dia)) mejor = { mes: me, semana: se, dia: di, pesos: pesos };
      }
    }
    return mejor;
  }
  function mezclaTxt(x) {
    return [[x.mes, 'mes', 'meses'], [x.semana, 'semana', 'semanas'], [x.dia, 'día', 'días']]
      .filter(function (a) { return a[0] > 0; }).map(function (a) { return a[0] + ' ' + (a[0] === 1 ? a[1] : a[2]); }).join(' + ');
  }

  function calcular() {
    var nombre = maquinaElegida();
    var m = nombre ? MAQUINAS[nombre] : null;
    var tarifa = tarifaElegida();
    var cantidad = parseInt(campoCantidad.value, 10);
    var regla = TARIFAS[tarifa];
    if (!m || !isFinite(cantidad) || cantidad < regla.min) return null;
    var n = equipos();
    var ams = amsElegidos();
    var mz = mezcla(m, regla.dias * cantidad, ams);
    var renta = mz.pesos * n;
    var total = renta + Math.round(renta * IVA * 100) / 100;
    var anticipo = !m.enTaller && elegido('pago', 'anticipo') === 'anticipo';
    var ahora = anticipo ? Math.round(total * ANTICIPO) : total;
    return {
      maquina: nombre, tarifa: tarifa, cantidad: cantidad, equipos: n, ams: ams, cobro: mezclaTxt(mz),
      renta: renta, iva: total - renta, total: total, ahora: ahora, resto: total - ahora,
      deposito: (m.deposito || 0) * n, enTaller: !!m.enTaller
    };
  }

  function pintarModoTaller(enTaller) {
    resumen.querySelector('[data-caja-deposito]').hidden = enTaller;
    resumen.querySelector('[data-caja-taller]').hidden = !enTaller;
    form.querySelector('[data-picker-deposito]').hidden = enTaller;
    form.querySelector('[data-hint-pago]').hidden = !enTaller;
    var op = form.querySelector('[data-op-total] input');
    form.querySelectorAll('input[name="pago"]').forEach(function (r) {
      if (r !== op) { r.disabled = enTaller; r.closest('.picker__item').style.opacity = enTaller ? '.45' : ''; }
    });
    if (enTaller) op.checked = true;
    marcarPicker();
  }

  function textoAms(ams, n) {
    return ams > 0 ? ' + ' + (ams > 1 ? ams + ' AMS' : 'AMS') + (n > 1 ? ' c/u' : '') : '';
  }

  function pintarResumen() {
    pintarVitrina();
    pintarAms();
    var c = calcular();
    var t = function (sel) { return resumen.querySelector(sel); };
    var regla = TARIFAS[tarifaElegida()];
    var elegida = MAQUINAS[maquinaElegida()];
    pintarModoTaller(!!(elegida && elegida.enTaller));

    if (!c) {
      t('[data-r-maquina]').textContent = maquinaElegida() ? 'Ajusta el tiempo' : 'Escoge una impresora';
      ['[data-r-renta]', '[data-r-iva]', '[data-r-total]', '[data-r-ahora]', '[data-r-resto]', '[data-r-deposito]']
        .forEach(function (s) { t(s).textContent = '—'; });
      return;
    }
    t('[data-r-maquina]').textContent = conMarca(c.maquina) + (c.equipos > 1 ? ' ×' + c.equipos : '') + textoAms(c.ams, c.equipos) + ' · ' + c.cantidad + ' ' +
      (c.cantidad === 1 ? regla.unidad.replace(/e?s$/, '') : regla.unidad) +
      (c.cobro !== c.cantidad + ' ' + (c.cantidad === 1 ? regla.unidad.replace(/e?s$/, '') : regla.unidad) ? ' (se cobra como ' + c.cobro + ')' : '');
    t('[data-r-renta]').textContent = mxn(c.renta);
    t('[data-r-iva]').textContent = mxn(c.iva);
    t('[data-r-total]').textContent = mxn(c.total);
    t('[data-r-ahora]').textContent = mxn(c.ahora);
    t('[data-r-resto]').textContent = mxn(c.resto);
    t('[data-fila-resto]').hidden = !c.resto;
    t('[data-r-deposito]').textContent = mxn(c.deposito);
  }

  function ajustarTarifa() {
    var regla = TARIFAS[tarifaElegida()];
    campoCantidad.min = regla.min;
    campoCantidad.max = regla.max;
    var v = parseInt(campoCantidad.value, 10);
    if (!isFinite(v) || v < regla.min) campoCantidad.value = regla.min;
    if (v > regla.max) campoCantidad.value = regla.max;
    etiquetaUnidad.textContent = regla.unidad;
    hintCantidad.textContent = regla.hint;
    mostrarError('cantidad', '');
  }

  /* --- Enlazado --------------------------------------------------------- */

  function marcarPicker() {
    form.querySelectorAll('.picker__item input').forEach(function (r) {
      r.closest('.picker__item').classList.toggle('is-checked', r.checked);
    });
  }

  form.addEventListener('change', function (e) {
    marcarPicker();
    if (e.target.name === 'tarifa') ajustarTarifa();
    if (e.target.name === 'maquina') mostrarError('maquina', '');
    if (e.target.name === 'tarifa' || e.target.name === 'cantidad') pedirDisponibilidad();
    pintarResumen();
    pintarDisp();
  });
  var espera = null;
  campoCantidad.addEventListener('input', function () {
    pintarResumen();
    clearTimeout(espera);
    espera = setTimeout(pedirDisponibilidad, 350);
  });
  campoEquipos.addEventListener('input', function () { mostrarError('equipos', ''); pintarResumen(); pintarDisp(); });
  campoAms.addEventListener('change', pintarResumen);
  campoInicio.addEventListener('input', function () { mostrarError('inicio', ''); pintarDisp(); });

  // "Rentar esta" en las tarjetas: escoge la máquina y baja al formulario.
  document.querySelectorAll('[data-rentar]').forEach(function (b) {
    b.addEventListener('click', function () {
      var r = form.querySelector('input[name="maquina"][value="' + b.dataset.rentar + '"]');
      if (!r || r.disabled) return;
      r.checked = true;
      marcarPicker();
      mostrarError('maquina', '');
      pintarResumen();
      pintarDisp();
      // Justo arriba del título «Aparta tu equipo», debajo del encabezado fijo.
      var titulo = document.querySelector('#rentar > .wrap > h2') || document.getElementById('rentar');
      var barra = document.querySelector('.site-header');
      window.scrollTo({ top: titulo.getBoundingClientRect().top + window.scrollY - (barra ? barra.offsetHeight : 66) - 16, behavior: 'smooth' });
    });
  });

  campoInicio.min = sumarDias(hoyMX(), 1);
  campoInicio.max = sumarDias(hoyMX(), 60);

  ajustarTarifa();
  marcarPicker();
  pintarResumen();
  pedirDisponibilidad();

  /* --- Validar y apartar ------------------------------------------------- */

  function validar() {
    limpiarErrores();
    var ok = true;
    var m = maquinaElegida();
    if (!m) { mostrarError('maquina', 'Escoge una impresora.'); ok = false; }

    var regla = TARIFAS[tarifaElegida()];
    var cantidad = parseInt(campoCantidad.value, 10);
    if (!isFinite(cantidad) || cantidad < regla.min || cantidad > regla.max) {
      mostrarError('cantidad', 'Entre ' + regla.min + ' y ' + regla.max + ' ' + regla.unidad + '.');
      ok = false;
    }
    var n = parseInt(campoEquipos.value, 10);
    if (!isFinite(n) || n < 1 || n > 10) { mostrarError('equipos', 'Entre 1 y 10.'); ok = false; }

    var inicio = campoInicio.value;
    if (!inicio) { mostrarError('inicio', 'Escoge desde qué día.'); ok = false; }
    else if (inicio < campoInicio.min) { mostrarError('inicio', 'El equipo se recoge a partir de mañana.'); ok = false; }
    else if (m && disp) {
      var libres = libresEn(m, inicio);
      if (libres === -1) { mostrarError('inicio', 'Entregas solo de lunes a viernes o previa cita los sábados.'); ok = false; }
      else if (libres !== null && libres < n) { mostrarError('inicio', 'No alcanza en esas fechas. Mira las fechas libres de abajo.'); ok = false; }
    }

    if (!form.nombre.value.trim()) { mostrarError('nombre', 'Escribe tu nombre.'); ok = false; }
    if (form.telefono.value.replace(/\D/g, '').length < 10) { mostrarError('telefono', 'Escribe un teléfono de 10 dígitos.'); ok = false; }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(form.correo.value.trim())) { mostrarError('correo', 'Escribe un correo válido.'); ok = false; }
    if (!form.acepto.checked) { mostrarError('acepto', 'Hay que aceptar para poder apartar.'); ok = false; }
    return ok;
  }

  var enviando = false;
  form.addEventListener('submit', function (e) {
    e.preventDefault();
    if (enviando) return;
    callar();
    if (!validar()) {
      var primero = form.querySelector('.renta-error:not([hidden])');
      if (primero) primero.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    var c = calcular();
    enviando = true;
    botonEnviar.disabled = true;
    botonEnviar.textContent = 'Apartando…';
    var cuerpo = {
      maquina: c.maquina, equipos: c.equipos, ams: c.ams, tarifa: c.tarifa, unidades: c.cantidad, inicio: campoInicio.value,
      pago: elegido('pago', 'anticipo'), deposito: elegido('deposito', 'efectivo'),
      nombre: form.nombre.value.trim(), telefono: form.telefono.value.trim(), correo: form.correo.value.trim(),
      para: form.para.value.trim(), acepto: true
    };
    (window.emishaTurnstile ? window.emishaTurnstile.agregar(form, cuerpo) : Promise.resolve(cuerpo)).then(function () {
      return fetch(API + '/renta/apartar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(cuerpo)
      });
    })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { return { ok: r.ok, status: r.status, j: j }; }); })
      .then(function (res) {
        if (res.ok && res.j.pagar) {
          botonEnviar.textContent = 'Abriendo Mercado Pago…';
          location.href = res.j.pagar;
          return;
        }
        if (res.status === 409) { dispClave = ''; pedirDisponibilidad(); }
        throw new Error(res.j.error || 'No se pudo apartar.');
      })
      .catch(function (err) {
        enviando = false;
        botonEnviar.disabled = false;
        botonEnviar.textContent = 'Apartar y pagar';
        decir((err && err.message && !/fetch|network/i.test(err.message) ? err.message : 'No pudimos conectar.') +
          ' Si sigue fallando, escríbenos:', 'error', { href: 'https://wa.me/' + WA_NUM, texto: 'WhatsApp' });
      });
  });

  /* --- De regreso de Mercado Pago ---------------------------------------- */

  var q = new URLSearchParams(location.search);
  var apId = q.get('apartado'), apLlave = q.get('t');
  // Desde las páginas de cada modelo (/renta/<modelo>/): /renta/?maquina=H3C#rentar
  // llega con esa máquina ya elegida (2026-12-11).
  var deModelo = q.get('maquina');
  if (deModelo && !apId) {
    var radioModelo = form.querySelector('input[name="maquina"][value="' + deModelo.replace(/"/g, '') + '"]');
    if (radioModelo && !radioModelo.disabled) {
      radioModelo.checked = true;
      marcarPicker();
      pintarResumen();
      pintarDisp();
    }
  }
  if (panelApartado && apId && apLlave) verApartado(apId, apLlave, 0);

  function verApartado(id, llave, intento) {
    fetch(API + '/renta/estado/' + encodeURIComponent(id) + '?t=' + encodeURIComponent(llave), { cache: 'no-store' })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
      .then(function (res) {
        if (!res.ok) { pintarApartado({ error: res.j.error || 'No encontramos esa renta.' }); return; }
        pintarApartado(res.j, intento);
        // Mercado Pago avisa unos segundos después de regresar: se pregunta otra vez.
        if (res.j.estado === 'pendiente_pago' && intento < 20) setTimeout(function () { verApartado(id, llave, intento + 1); }, 4000);
      })
      .catch(function () { if (intento < 5) setTimeout(function () { verApartado(id, llave, intento + 1); }, 4000); });
  }

  function pintarApartado(r, intento) {
    var p = panelApartado;
    p.textContent = '';
    p.hidden = false;
    if (r.error) {
      p.appendChild(nodo('h3', 'No encontramos tu renta'));
      p.appendChild(nodo('p', r.error + ' Si ya pagaste, escríbenos por WhatsApp con tu correo y lo revisamos.'));
      if (!intento) p.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    var pagada = r.estado === 'apartada' || r.estado === 'entregada' || r.estado === 'devuelta';
    var titulo = pagada ? '¡Listo! Tu renta está apartada'
      : r.estado === 'pendiente_pago' ? (r.pagar ? 'Falta el pago' : 'Estamos confirmando tu pago…')
      : r.estado === 'vencida' ? 'El apartado venció' : 'Esta renta está ' + r.estado;
    p.appendChild(nodo('h3', titulo));
    if (r.estado === 'pendiente_pago') {
      p.appendChild(nodo('p', r.pagar
        ? 'Tu máquina sigue apartada un rato. Si ya pagaste, espera unos segundos a que Mercado Pago lo confirme; si no, termina el pago aquí:'
        : 'Mercado Pago tarda unos segundos en avisarnos. Esta página se actualiza sola.'));
    } else if (r.estado === 'vencida') {
      p.appendChild(nodo('p', 'No vimos el pago a tiempo y la máquina se liberó. Si sí pagaste, escríbenos por WhatsApp y lo arreglamos; si no, puedes apartar otra vez aquí abajo.'));
    } else if (pagada) {
      p.appendChild(nodo('p', 'Te mandamos un correo con todo esto y con tu contrato. Folio ' + r.folio + '.'));
    }
    var dl = nodo('dl');
    function fila(k, v) { if (v) { dl.appendChild(nodo('dt', k)); dl.appendChild(nodo('dd', v)); } }
    fila('Equipo', conMarca(r.maquina) + (r.equipos > 1 ? ' ×' + r.equipos : '') + textoAms(r.ams, r.equipos) + ' · ' + r.tiempo);
    fila(r.en_taller ? 'Empiezas' : 'Recoges', fechaLarga(r.inicio, true) + ', de 12:00 a 18:00');
    fila(r.en_taller ? 'Terminas' : 'Devuelves', fechaLarga(r.fin, true) + ', de 12:00 a 18:00');
    fila('Total de la renta', mxn(r.total_c / 100) + ' con IVA');
    if (pagada) fila('Pagado', mxn(r.pagado_c / 100));
    if (pagada && r.resto_c) fila('Resto al recoger', mxn(r.resto_c / 100));
    if (r.deposito_c) fila('Depósito al recoger', mxn(r.deposito_c / 100) + ' en ' + (r.deposito_forma || 'efectivo o transferencia') + ' (se te devuelve)');
    p.appendChild(dl);
    if (pagada && !r.en_taller) {
      p.appendChild(nodo('p', 'Al recoger trae tu INE o pasaporte y un comprobante de domicilio de menos de 3 meses. Taller: Av. División del Norte 1354, Piso 1, Letrán del Valle, Benito Juárez.'));
    }
    if (r.pagar) {
      var a = nodo('a', 'Pagar ahora', 'btn btn--primary'); a.href = r.pagar; p.appendChild(a);
    }
    (r.contratos || []).forEach(function (u, i) {
      var c = nodo('a', r.contratos.length > 1 ? 'Contrato ' + (i + 1) + ' de ' + r.contratos.length : 'Ver tu contrato', 'btn btn--primary');
      c.href = u; c.target = '_blank'; c.rel = 'noopener';
      p.appendChild(c);
    });
    var w = nodo('a', 'WhatsApp', 'btn btn--ghost'); w.href = 'https://wa.me/' + WA_NUM; w.target = '_blank'; w.rel = 'noopener';
    p.appendChild(w);
    if (!intento) p.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

})();
