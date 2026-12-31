/* Emisha — /reparacion/envio/: el cliente de fuera de CDMX cotiza y paga la
   guía para mandarnos su impresora. El worker de checkout cotiza en Skydropx
   (del domicilio del cliente al taller), cobra con Mercado Pago lo que cobra
   la paquetería + 15 %, y el taller compra la guía después desde /admin; al
   cliente le llega el PDF por correo. El precio nunca sale de aquí: el
   worker cobra lo que él mismo cotizó. */
(function () {
  'use strict';

  var API = (/^(localhost|127\.0\.0\.1)$/.test(location.hostname))
    ? 'http://localhost:8787'
    : 'https://emisha-checkout.matosic-hrvoje.workers.dev';

  // Las citas viven en el worker de reparaciones (el mismo que usa /reparacion/).
  var API_CITAS = (/^(localhost|127\.0\.0\.1)$/.test(location.hostname))
    ? 'http://localhost:8788'
    : 'https://citas.emisha.com.mx';

  var form = document.querySelector('[data-envio-form]');
  if (!form) return;
  var f = form.elements;
  var aviso = document.querySelector('[data-envio-aviso]');
  var btnCotizar = form.querySelector('[data-cotizar]');
  var estadoCot = form.querySelector('[data-cotizar-estado]');
  var caja = form.querySelector('[data-opciones]');
  var lista = form.querySelector('[data-opciones-lista]');
  var btnPagar = form.querySelector('[data-pagar]');
  var cpEstado = form.querySelector('[data-cp-estado]');
  var coloniaSel = form.querySelector('[data-colonia-sel]');
  var mxn = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN', maximumFractionDigits: 0 });

  var cotizacion = null;   // {cotizacion_id, opciones, cp}
  var cpUltimo = '';

  function decir(texto, tipo) {
    if (!texto) { aviso.hidden = true; return; }
    aviso.className = 'cita-aviso' + (tipo ? ' cita-aviso--' + tipo : '');
    aviso.textContent = texto;
    aviso.hidden = false;
    aviso.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  // Para lo que va dentro de innerHTML (también entre comillas de atributo).
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // Tope de espera, igual que en la tienda: un «Preguntando…» eterno se ve
  // como una página rota. Sin AbortSignal.timeout (Safari < 16) va sin tope.
  var T_LEER = 15000;
  var T_ENVIAR = 30000;
  function limite(ms) {
    return (window.AbortSignal && AbortSignal.timeout) ? AbortSignal.timeout(ms) : undefined;
  }

  // El botón de pagar solo lleva a Mercado Pago.
  var URL_MP = /^https:\/\/([a-z0-9-]+\.)*mercadopago\.com(\.mx)?\//;

  // Lo que se le dice al cliente cuando algo falla: el mensaje del worker si
  // lo hubo (ya viene en español); si no, uno nuestro, nunca el «Failed to
  // fetch» del navegador.
  function errorServidor(texto) {
    var e = new Error(texto);
    e.servidor = true;
    return e;
  }
  function mensajeDe(e, generico) {
    if (e && e.servidor) return e.message;
    if (e && e.name === 'TimeoutError') return 'El servidor tardó demasiado en contestar.';
    return generico;
  }

  /* ---------------- Bloques repetibles: impresoras y cajas -------------- */
  // Hasta 5 de cada uno (el worker pone el mismo tope). El primer bloque es la
  // plantilla: los demás son copias vacías con ids propios.
  var MAX = 5;
  var equiposCont = form.querySelector('[data-equipos]');
  var cajasCont = form.querySelector('[data-cajas]');
  var btnOtraImp = form.querySelector('[data-agregar-equipo]');
  var btnOtraCaja = form.querySelector('[data-agregar-caja]');
  var plantillaEquipo = equiposCont.querySelector('[data-equipo]').cloneNode(true);
  var plantillaCaja = cajasCont.querySelector('[data-caja]').cloneNode(true);
  var serie = 0;

  function bloques(cont, sel) { return Array.prototype.slice.call(cont.querySelectorAll(sel)); }
  function equipos() { return bloques(equiposCont, '[data-equipo]'); }
  function cajasBloques() { return bloques(cajasCont, '[data-caja]'); }

  function copia(plantilla) {
    var b = plantilla.cloneNode(true);
    serie++;
    b.querySelectorAll('[id]').forEach(function (el) { el.id = el.id + '-' + serie; });
    b.querySelectorAll('label[for]').forEach(function (el) { el.htmlFor = el.htmlFor + '-' + serie; });
    b.querySelectorAll('input, textarea, select').forEach(function (el) {
      if (el.type === 'radio') {
        // Cada impresora es su propio grupo de radios: si no, escoger el
        // modelo de la segunda le quitaría el suyo a la primera.
        el.checked = false;
        el.name = el.name.replace(/-\d+$/, '') + '-' + serie;
      } else el.value = '';
    });
    return b;
  }

  /* Marca → modelo, igual que en /reparacion/: la marca filtra las tarjetas
     de modelo; «Otra marca» pide el modelo escrito. */
  function marcaDe(valor) {
    if (/^Anycubic /.test(valor)) return 'anycubic';
    if (/^Elegoo /.test(valor)) return 'elegoo';
    return /^Creality /.test(valor) ? 'creality' : 'bambu';
  }
  function ponerMarca(b, marca) {
    var r = b.querySelector('[data-marca-radio][value="' + marca + '"]');
    if (r) r.checked = true;
    var pick = b.querySelector('[data-picker-modelo]');
    pick.hidden = marca === 'otra';
    b.querySelectorAll('[data-modelo-radio]').forEach(function (m) {
      // Sin marca todavía (en gris): todos los modelos, para ver lo que hay.
      var fuera = !!marca && marcaDe(m.value) !== marca;
      m.closest('.picker__item').classList.toggle('picker__item--modelo-oculto', fuera);
      if (fuera) m.checked = false;
    });
    var campo = b.querySelector('[data-modelo-otro-campo]');
    campo.hidden = marca !== 'otra';
    b.querySelector('[data-modelo-otro]').required = marca === 'otra';
  }
  function marcaElegida(b) { var r = b.querySelector('[data-marca-radio]:checked'); return r ? r.value : ''; }
  function modeloElegido(b) { var r = b.querySelector('[data-modelo-radio]:checked'); return r ? r.value : ''; }

  function numerar() {
    var eq = equipos(), cj = cajasBloques();
    eq.forEach(function (b, i) {
      b.querySelector('[data-equipo-num]').textContent = eq.length > 1 ? 'Impresora ' + (i + 1) : '';
      b.querySelector('[data-quitar-equipo]').hidden = eq.length < 2;
    });
    cj.forEach(function (b, i) {
      b.querySelector('[data-caja-num]').textContent = cj.length > 1 ? 'Caja ' + (i + 1) : '';
      b.querySelector('[data-quitar-caja]').hidden = cj.length < 2;
    });
    btnOtraImp.hidden = eq.length >= MAX;
    btnOtraCaja.hidden = cj.length >= MAX;
    form.querySelector('[data-varias-nota]').hidden = eq.length < 2;
    form.querySelector('[data-varias-cajas]').hidden = cj.length < 2;
  }

  /* ---------------- Paso a paso (como /reparacion/) --------------------
     Lo que todavía no toca se ve en gris y no se puede tocar. Dentro de cada
     impresora: marca → modelo → falla. Luego los pasos grandes se abren con
     «Continuar» (impresoras → caja → dirección) y «Tus datos» y el botón de
     pagar se abren cuando sale la cotización. */
  var suave = !(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
  function cerrar(el) {
    if (!el) return;
    el.classList.add('cfg-paso');
    el.setAttribute('data-cfg-oculto', '');
    el.inert = true;
  }
  function abrir(el) {
    if (!el || !el.hasAttribute('data-cfg-oculto')) return false;
    el.removeAttribute('data-cfg-oculto');
    el.inert = false;
    return true;
  }
  function altoEncabezado() {
    var h = document.querySelector('.site-header');
    if (!h) return 0;
    var pos = getComputedStyle(h).position;
    return pos === 'sticky' || pos === 'fixed' ? h.getBoundingClientRect().height : 0;
  }
  // Baja (nunca sube) hasta `ancla` (la tarjeta que se acaba de escoger, para
  // que quede arriba completa con el paso nuevo debajo) o hasta `el`.
  function bajarA(el, ancla) {
    if (!el) return;
    requestAnimationFrame(function () {
      var ref = ancla || el;
      var y = ref.getBoundingClientRect().top + window.scrollY - altoEncabezado() - 12;
      if (y <= window.scrollY + 4) return;
      window.scrollTo({ top: y, behavior: suave ? 'smooth' : 'auto' });
    });
  }
  function campoFalla(b) { return b.querySelector('[data-falla]').closest('.field'); }
  function prepararBloque(b) {
    cerrar(b.querySelector('[data-picker-modelo]'));
    cerrar(campoFalla(b));
  }
  function abrirBloque(b) {
    abrir(b.querySelector('[data-picker-modelo]'));
    abrir(campoFalla(b));
  }

  equiposCont.addEventListener('change', function (ev) {
    var t = ev.target, b = t.closest('[data-equipo]');
    if (!b) return;
    if (t.matches('[data-marca-radio]')) {
      ponerMarca(b, t.value);
      if (t.value === 'otra') {
        abrir(campoFalla(b));
        var otro = b.querySelector('[data-modelo-otro]');
        bajarA(otro);
        otro.focus({ preventScroll: true });
        return;
      }
      var pick = b.querySelector('[data-picker-modelo]');
      bajarA(pick, abrir(pick) ? t.closest('.picker__item') : null);
      return;
    }
    if (t.matches('[data-modelo-radio]')) {
      var fl = campoFalla(b);
      bajarA(fl, abrir(fl) ? t.closest('.picker__item') : null);
    }
  });
  equiposCont.addEventListener('click', function (ev) {
    var q = ev.target.closest('[data-quitar-equipo]');
    if (!q) return;
    q.closest('[data-equipo]').remove();
    numerar();
  });
  cajasCont.addEventListener('click', function (ev) {
    var q = ev.target.closest('[data-quitar-caja]');
    if (!q) return;
    q.closest('[data-caja]').remove();
    numerar();
    invalidar();
  });

  // Otra impresora: casi siempre es otra caja, así que se agrega también una
  // caja vacía mientras haya menos cajas que impresoras.
  function agregarEquipo() {
    var b = copia(plantillaEquipo);
    ponerMarca(b, '');
    prepararBloque(b);
    equiposCont.appendChild(b);
    if (cajasBloques().length < equipos().length && cajasBloques().length < MAX) agregarCaja();
    numerar();
    return b;
  }
  function agregarCaja() {
    cajasCont.appendChild(copia(plantillaCaja));
    numerar();
    invalidar();
  }
  btnOtraImp.addEventListener('click', function () {
    var b = agregarEquipo();
    b.querySelector('[data-marca-radio]').focus({ preventScroll: true });
    bajarA(b);
  });
  btnOtraCaja.addEventListener('click', function () {
    agregarCaja();
    var u = cajasBloques();
    u[u.length - 1].querySelector('input').focus();
  });
  numerar();
  prepararBloque(equiposCont.querySelector('[data-equipo]'));

  /* ---------------- «¿Cómo nos encontraste?» ---------------------------- */
  var refDetalle = form.querySelector('[data-referencia-detalle]');
  f.referencia.addEventListener('change', function () {
    refDetalle.hidden = !(f.referencia.value === 'recomendacion' || f.referencia.value === 'otro');
  });

  /* ---------------- Código postal → colonia, municipio, estado ---------- */
  function mostrarInputColonia(valor) {
    coloniaSel.hidden = true;
    f.colonia.hidden = false;
    if (valor != null) f.colonia.value = valor;
  }
  function mostrarSelectColonia(colonias) {
    coloniaSel.innerHTML = '<option value="">Elige tu colonia</option>' +
      colonias.map(function (c) { return '<option>' + esc(c) + '</option>'; }).join('') +
      '<option value="__otra__">Otra (escribirla)</option>';
    coloniaSel.hidden = false;
    f.colonia.hidden = true;
    f.colonia.value = '';
  }
  coloniaSel.addEventListener('change', function () {
    if (coloniaSel.value === '__otra__') { mostrarInputColonia(''); f.colonia.focus(); return; }
    f.colonia.value = coloniaSel.value;
    invalidar();
  });

  function buscarCp() {
    var codigo = (f.cp.value || '').trim();
    if (!/^[0-9]{5}$/.test(codigo) || codigo === cpUltimo) return;
    cpUltimo = codigo;
    cpEstado.textContent = 'Buscando…';
    fetch(API + '/cp?codigo=' + codigo, { signal: limite(T_LEER) })
      .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })
      .then(function (r) {
        if (!r.ok) {
          // No está en SEPOMEX: casi siempre es un dígito equivocado, y las
          // paqueterías tampoco lo aceptan (Skydropx contesta "no existe").
          mostrarInputColonia();
          f.ciudad.value = f.estado.value = '';
          cpEstado.textContent = 'Ese código postal no existe en el catálogo de Correos de México. Revísalo: viene en tu recibo de luz o en Google Maps.';
          return;
        }
        f.ciudad.value = r.d.municipio;
        f.estado.value = r.d.estado;
        var colonias = r.d.colonias || [];
        if (colonias.length === 1) mostrarInputColonia(colonias[0]);
        else if (colonias.length > 1) mostrarSelectColonia(colonias);
        else mostrarInputColonia();
        cpEstado.textContent = r.d.municipio + ', ' + r.d.estado;
      })
      .catch(function () {
        cpUltimo = '';
        mostrarInputColonia();
        cpEstado.textContent = 'No pudimos consultar el código postal. Escribe los datos a mano.';
      });
  }
  f.cp.addEventListener('input', function () {
    invalidar();
    if (/^[0-9]{5}$/.test(f.cp.value.trim())) buscarCp();
  });

  /* ---------------- Cotizar ------------------------------------------- */
  // Cualquier cambio en la caja o el lugar vuelve a pedir cotización: el
  // precio depende de las dos cosas.
  function invalidar() {
    if (!cotizacion) return;
    cotizacion = null;
    caja.hidden = true;
    lista.innerHTML = '';
    btnPagar.disabled = true;
    btnPagar.textContent = 'Pagar guía';
    estadoCot.textContent = 'Cambiaste datos: vuelve a cotizar.';
  }
  ['colonia', 'ciudad', 'estado', 'valor_mxn'].forEach(function (k) {
    f[k].addEventListener('input', invalidar);
  });
  cajasCont.addEventListener('input', invalidar);

  // Seguro: el valor declarado cambia el precio, y sin caja original no se
  // ofrece Estafeta; las dos cosas piden cotizar otra vez.
  var asegurar = form.querySelector('[data-asegurar]');
  var camposSeguro = form.querySelector('[data-seguro-campos]');
  asegurar.addEventListener('change', function () {
    camposSeguro.hidden = !asegurar.checked;
    f.valor_mxn.required = asegurar.checked;
    invalidar();
  });
  Array.prototype.forEach.call(f.caja_original, function (r) { r.addEventListener('change', invalidar); });
  function datosSeguro() {
    var original = form.querySelector('input[name="caja_original"]:checked');
    return {
      quiere: asegurar.checked,
      valor_mxn: asegurar.checked ? parseFloat(f.valor_mxn.value) : null,
      caja_original: !!(original && original.value === 'si')
    };
  }

  function datosCajas() {
    return cajasBloques().map(function (b) {
      function v(k) { return parseFloat(b.querySelector('[data-medida="' + k + '"]').value); }
      return { peso_kg: v('peso_kg'), largo_cm: v('largo_cm'), ancho_cm: v('ancho_cm'), alto_cm: v('alto_cm') };
    });
  }

  function revisarEls(els) {
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      if (el && !el.checkValidity()) { el.reportValidity(); el.focus(); return false; }
    }
    return true;
  }
  function revisar(campos) {
    return revisarEls(campos.map(function (k) { return f[k]; }));
  }
  function datosImpresoras() {
    return equipos().map(function (b) {
      return {
        modelo: marcaElegida(b) === 'otra' ? (b.querySelector('[data-modelo-otro]').value.trim() || 'Otro') : modeloElegido(b),
        falla: b.querySelector('[data-falla]').value.trim()
      };
    });
  }

  btnCotizar.addEventListener('click', function () {
    decir('');
    // La colonia puede estar escondida tras el select: se revisa aparte.
    if (!revisarEls(cajasCont.querySelectorAll('input'))) return;
    if (!form.querySelector('input[name="caja_original"]:checked')) { decir('Dinos si va en su caja original.', 'error'); return; }
    if (asegurar.checked && !revisar(['valor_mxn'])) return;
    if (!revisar(['cp', 'ciudad', 'estado'])) return;
    if (!f.colonia.value.trim()) { decir('Elige tu colonia.', 'error'); return; }
    btnCotizar.disabled = true;
    estadoCot.textContent = 'Preguntando a las paqueterías… (unos segundos)';
    fetch(API + '/recoleccion/cotizar', {
      method: 'POST',
      signal: limite(T_ENVIAR),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        direccion: { cp: f.cp.value.trim(), colonia: f.colonia.value.trim(), ciudad: f.ciudad.value.trim(), estado: f.estado.value.trim() },
        cajas: datosCajas(),
        seguro: datosSeguro()
      })
    })
      .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })
      .then(function (r) {
        if (!r.ok) throw errorServidor(r.d.error || 'No pudimos cotizar.');
        cotizacion = { cotizacion_id: r.d.cotizacion_id, opciones: r.d.opciones, cp: f.cp.value.trim(), seguro: r.d.seguro };
        var seg = r.d.seguro;
        lista.innerHTML = r.d.opciones.map(function (o, i) {
          var dias = o.dias ? (o.dias === 1 ? '1 día' : o.dias + ' días') : '';
          return '<label class="opcion"><input type="radio" name="tarifa" value="' + esc(o.id) + '"' + (i === 0 ? ' checked' : '') + '>' +
            '<span class="opcion__txt"><b>' + esc(o.paqueteria) + '</b>' +
            '<small>' + esc([o.servicio, dias && 'llega en ' + dias].filter(Boolean).join(' · ')) + '</small>' +
            (seg ? '<small>Guía ' + mxn.format(o.centavos / 100) + ' + seguro ' + mxn.format(seg.centavos / 100) + '</small>' : '') +
            '</span><b class="precio">' + mxn.format(o.total_centavos / 100) + '</b></label>';
        }).join('');
        caja.hidden = false;
        estadoCot.textContent = '';
        abrirDatos();
        bajarA(caja);
        btnPagar.disabled = false;
        precioBoton();
      })
      .catch(function (e) {
        estadoCot.textContent = '';
        decir(mensajeDe(e, 'No pudimos cotizar.') + ' Inténtalo de nuevo o escríbenos por WhatsApp al 55 7563 9255.', 'error');
      })
      .then(function () { btnCotizar.disabled = false; });
  });

  function elegida() {
    if (!cotizacion) return null;
    var r = form.querySelector('input[name="tarifa"]:checked');
    if (!r) return null;
    for (var i = 0; i < cotizacion.opciones.length; i++) if (cotizacion.opciones[i].id === r.value) return cotizacion.opciones[i];
    return null;
  }
  function precioBoton() {
    var o = elegida();
    btnPagar.textContent = o
      ? (cotizacion.seguro ? 'Pagar guía y seguro · ' : 'Pagar guía · ') + mxn.format(o.total_centavos / 100)
      : 'Pagar guía';
  }
  lista.addEventListener('change', precioBoton);

  /* ---------------- Viene de una cita (?cita=<uuid>) ------------------- */
  // «Quiero enviar mi impresora» en la página de su cita: llega con nombre,
  // modelo y falla ya puestos, y el pedido queda ligado a esa cita para que
  // el taller sepa que ya no viene en persona. Correo y WhatsApp no salen de
  // la consulta pública de la cita, así que se piden aquí.
  var citaId = new URLSearchParams(location.search).get('cita');
  var cita = null;
  if (citaId && /^[0-9a-f-]{36}$/.test(citaId)) {
    // La llave del correo (?t=): sin ella el worker solo da folio y estado.
    var llave = new URLSearchParams(location.search).get('t') || '';
    fetch(API_CITAS + '/cita/' + citaId + (/^[0-9a-f]{32}$/i.test(llave) ? '?t=' + llave : ''), { signal: limite(T_LEER) })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (c) {
        if (!c || c.estado !== 'nueva') return;
        // Sin llave válida la cita no se liga (el checkout la verifica con citas).
        cita = { id: c.cita_id, folio: c.folio, llave: /^[0-9a-f]{32}$/i.test(llave) ? llave : undefined };
        if (!f.nombre.value) f.nombre.value = c.nombre || '';
        var equipos = (c.equipos && c.equipos.length) ? c.equipos : [{ modelo: c.modelo, descripcion: '', tipo_falla: c.tipo_falla }];
        // El modelo de la cita viene legible ("Bambu Lab X1 Carbon"): se busca
        // la opción más larga que aparezca en el texto ("A1 mini" antes que "A1").
        // Un bloque por impresora de la cita (hasta MAX).
        var opciones = Array.prototype.map.call(equiposCont.querySelectorAll('[data-equipo] [data-modelo-radio]'), function (o) { return o.value; })
          .filter(function (v, i, a) { return a.indexOf(v) === i; })
          .sort(function (a, b) { return b.length - a.length; });
        equipos.slice(0, MAX).forEach(function (e, i) {
          var b = i === 0 ? equiposCont.querySelector('[data-equipo]') : agregarEquipo();
          var texto = String(e.modelo || '');
          var hallado = opciones.filter(function (v) { return texto.toLowerCase().indexOf(v.toLowerCase()) !== -1; })[0];
          ponerMarca(b, hallado ? marcaDe(hallado) : 'otra');
          if (hallado) b.querySelector('[data-modelo-radio][value="' + hallado + '"]').checked = true;
          else b.querySelector('[data-modelo-otro]').value = texto.slice(0, 50);
          abrirBloque(b);
          var falla = b.querySelector('[data-falla]');
          if (!falla.value) {
            falla.value = [e.tipo_falla, e.descripcion].filter(Boolean).join('. ') +
              ((e.trae_ams || (equipos.length === 1 && c.trae_ams)) ? '\nMando también el AMS.' : '');
          }
        });
        var nota = document.createElement('div');
        nota.className = 'cita-aviso cita-aviso--ok';
        nota.innerHTML = 'Vas a mandar por paquetería la impresora de tu cita <b>' + esc(c.folio) + '</b>. ' +
          'Ya no tienes que venir el ' + esc(c.fecha_legible) + '; tu cita queda como tu orden de reparación. ' +
          'Solo falta la caja, tu dirección y tus datos.';
        form.parentNode.insertBefore(nota, form);
      })
      .catch(function () { /* sin cita, el formulario sirve igual */ });
  }

  /* ---------------- Pagar --------------------------------------------- */
  function origenWeb() {
    try { return JSON.parse(localStorage.getItem('emisha-origen-v1')) || undefined; } catch (e) { return undefined; }
  }

  /* ---------------- Firma de las condiciones (2026-12-16) ---------------
     El cliente firma antes de pagar; al salir la guía entregada, citas arma
     su hoja de recepción ya firmada y en el taller nadie espera la firma. */
  var firmaCaja = form.querySelector('[data-envio-firma]');
  var pad = (function () {
    var cv = firmaCaja && firmaCaja.querySelector('[data-pad]');
    if (!cv) return null;
    var ctx, dib = false, trazos = 0;
    function medir() {
      var r = cv.getBoundingClientRect(), k = window.devicePixelRatio || 1;
      if (!r.width) return;
      cv.width = Math.round(r.width * k); cv.height = Math.round(r.height * k);
      ctx = cv.getContext('2d'); ctx.scale(k, k);
      ctx.lineWidth = 2.4; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = '#0b1f4d';
      trazos = 0;
    }
    function pt(e) { var r = cv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }
    cv.addEventListener('pointerdown', function (e) {
      if (!ctx || !cv.width) medir();
      if (!ctx) return;
      e.preventDefault(); cv.setPointerCapture(e.pointerId); dib = true;
      var p = pt(e); ctx.beginPath(); ctx.moveTo(p[0], p[1]); ctx.lineTo(p[0] + 0.1, p[1] + 0.1); ctx.stroke();
    });
    cv.addEventListener('pointermove', function (e) { if (!dib) return; var p = pt(e); ctx.lineTo(p[0], p[1]); ctx.stroke(); trazos++; });
    ['pointerup', 'pointercancel', 'pointerleave'].forEach(function (t) { cv.addEventListener(t, function () { dib = false; }); });
    firmaCaja.querySelector('[data-pad-borrar]').addEventListener('click', medir);
    // El paso puede estar cerrado (sin medidas) al cargar: se mide al verse.
    if ('IntersectionObserver' in window) new IntersectionObserver(function (es) { if (es[0].isIntersecting && !trazos) medir(); }).observe(cv);
    else setTimeout(medir, 0);
    return { vacia: function () { return trazos < 8; }, png: function () { return cv.toDataURL('image/png'); } };
  })();
  function faltaFirma() {
    if (!pad) return null;
    if (!firmaCaja.querySelector('[data-acepta-cond]').checked) return ['Marca que leíste y aceptas las condiciones del servicio.', firmaCaja.querySelector('.envio-acepta')];
    if (pad.vacia()) return ['Firma en el recuadro, con el dedo o el mouse.', firmaCaja.querySelector('[data-pad]')];
    return null;
  }
  // Manda la firma con el pedido ya creado. Si falla no se detiene el pago:
  // el taller le manda después el enlace para firmar en su celular.
  function mandarFirma(pedidoId) {
    if (!pad || !pedidoId) return Promise.resolve();
    return fetch(API_CITAS + '/envio-firma', {
      method: 'POST', signal: limite(8000), headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pedido_id: pedidoId, cliente: pad.png(), acepta: true, nombre: f.nombre.value.trim() })
    }).catch(function () {});
  }

  form.addEventListener('submit', function (ev) {
    ev.preventDefault();
    decir('');
    var o = elegida();
    if (!o) { decir('Primero cotiza y elige una paquetería.', 'error'); return; }
    var eqs = equipos();
    for (var k = 0; k < eqs.length; k++) {
      var cual = eqs.length > 1 ? ' de la impresora ' + (k + 1) : '';
      var mk = marcaElegida(eqs[k]);
      if (!mk) { decir('Elige la marca' + cual + '.', 'error'); return; }
      if (mk !== 'otra' && !modeloElegido(eqs[k])) { decir('Elige el modelo' + cual + '.', 'error'); return; }
    }
    if (!revisarEls(equiposCont.querySelectorAll('input:not([type=radio]), textarea'))) return;
    if (!revisar(['calle', 'nombre', 'telefono', 'correo'])) return;
    var sinFirma = faltaFirma();
    if (sinFirma) {
      decir(sinFirma[0], 'error');
      if (sinFirma[1]) sinFirma[1].scrollIntoView({ behavior: suave ? 'smooth' : 'auto', block: 'center' });
      return;
    }

    btnPagar.disabled = true;
    btnPagar.textContent = 'Abriendo Mercado Pago…';
    fetch(API + '/recoleccion', {
      method: 'POST',
      signal: limite(T_ENVIAR),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        cotizacion_id: cotizacion.cotizacion_id,
        tarifa_id: o.id,
        cliente: {
          nombre: f.nombre.value.trim(),
          correo: f.correo.value.trim(),
          telefono: f.telefono.value.trim(),
          referencia: f.referencia.value,
          referencia_detalle: f.referencia_detalle.value.trim()
        },
        direccion: {
          calle: f.calle.value.trim(), colonia: f.colonia.value.trim(), cp: f.cp.value.trim(),
          ciudad: f.ciudad.value.trim(), estado: f.estado.value.trim(), referencias: f.referencias.value.trim()
        },
        impresoras: datosImpresoras(),
        cita: cita || undefined,
        origen_web: origenWeb()
      })
    })
      .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, status: r.status, d: d }; }); })
      .then(function (r) {
        if (!r.ok) {
          // 409 = la cotización venció o cambió el CP: hay que cotizar otra vez.
          if (r.status === 409) invalidar();
          throw errorServidor(r.d.error || 'No pudimos crear el pago.');
        }
        // Solo se sale hacia Mercado Pago; otra URL no se sigue.
        if (!URL_MP.test(String(r.d.url_pago))) throw errorServidor('No se pudo abrir Mercado Pago.');
        try { localStorage.setItem('emisha-ultimo-pedido', r.d.pedido_id); } catch (e) {}
        var url = r.d.url_pago;
        return mandarFirma(r.d.pedido_id).then(function () { location.href = url; });
      })
      .catch(function (e) {
        decir(mensajeDe(e, 'No pudimos crear el pago.') + ' Si sigue fallando, escríbenos por WhatsApp al 55 7563 9255.', 'error');
        btnPagar.disabled = !cotizacion;
        precioBoton();
      });
  });
  /* ---------------- Pasos grandes con «Continuar» ---------------------- */
  var pasosForm = Array.prototype.filter.call(form.children, function (x) { return x.classList.contains('cita-paso'); });
  var enviarFinal = Array.prototype.filter.call(form.children, function (x) { return x.classList.contains('cita-enviar'); })[0];

  function faltaImpresoras() {
    var eqs = equipos();
    for (var k = 0; k < eqs.length; k++) {
      var b = eqs[k], cual = eqs.length > 1 ? ' de la impresora ' + (k + 1) : '';
      var mk = marcaElegida(b);
      if (!mk) return ['Elige la marca' + cual + '.', b.querySelector('[data-picker-marca]')];
      if (mk === 'otra' && !b.querySelector('[data-modelo-otro]').value.trim()) return ['Dinos qué marca y modelo es' + cual + '.', b.querySelector('[data-modelo-otro]')];
      if (mk !== 'otra' && !modeloElegido(b)) return ['Elige el modelo' + cual + '.', b.querySelector('[data-picker-modelo]')];
      if (b.querySelector('[data-falla]').value.trim().length < 5) return ['Cuéntanos qué falla tiene' + cual + '.', b.querySelector('[data-falla]')];
    }
    return null;
  }
  function faltaCaja() {
    var ins = cajasCont.querySelectorAll('input');
    for (var i = 0; i < ins.length; i++) {
      if (!ins[i].checkValidity()) {
        var n = cajasBloques().length > 1 ? ' de la caja ' + (cajasBloques().indexOf(ins[i].closest('[data-caja]')) + 1) : '';
        var et = form.querySelector('label[for="' + ins[i].id + '"]');
        return ['Falta ' + (et ? et.textContent.trim().toLowerCase() : 'un dato') + n + '.', ins[i]];
      }
    }
    if (!form.querySelector('input[name="caja_original"]:checked')) return ['Dinos si va en su caja original.', form.querySelector('.envio-si-no')];
    if (asegurar.checked && !f.valor_mxn.checkValidity()) return ['Dinos cuánto vale (de $1,000 a $150,000).', f.valor_mxn];
    return null;
  }

  function botonSeguir(paso, siguiente, revisarPaso) {
    var cont = document.createElement('div');
    cont.className = 'cfg-seguir';
    cont.innerHTML = '<button type="button" class="btn btn--accent">Continuar</button><p class="cfg-falta" aria-live="polite"></p>';
    paso.appendChild(cont);
    cont.querySelector('button').addEventListener('click', function () {
      var aviso = cont.querySelector('.cfg-falta');
      var falta = revisarPaso();
      if (falta) {
        aviso.textContent = falta[0];
        if (falta[1]) {
          falta[1].scrollIntoView({ behavior: suave ? 'smooth' : 'auto', block: 'center' });
          if (/^(INPUT|TEXTAREA|SELECT)$/.test(falta[1].tagName)) falta[1].focus({ preventScroll: true });
        }
        return;
      }
      aviso.textContent = '';
      cont.setAttribute('data-cfg-usado', '');
      abrir(siguiente);
      bajarA(siguiente);
    });
  }

  function abrirDatos() {
    if (pasosForm[3]) abrir(pasosForm[3]);
    abrir(enviarFinal);
  }

  if (pasosForm.length >= 4 && enviarFinal) {
    pasosForm.slice(1).concat([enviarFinal]).forEach(cerrar);
    botonSeguir(pasosForm[0], pasosForm[1], faltaImpresoras);
    botonSeguir(pasosForm[1], pasosForm[2], faltaCaja);
  }
})();
