/* Emisha — tienda: catálogo vivo + carrito + checkout.
   El catálogo y el stock vienen del worker de checkout (que a su vez habla
   con el inventario central). Aquí no hay precios propios: lo que pinta la
   página es informativo y el cobro real siempre se calcula en el servidor.

   El carrito vive en localStorage. El carrito_id identifica UN intento de
   compra: si el contenido cambia, se genera uno nuevo; si solo se reintenta
   el pago (doble clic, recarga), se conserva y el servidor responde con el
   mismo pedido (replay seguro). */
(function () {
  'use strict';

  var API = 'https://emisha-checkout.matosic-hrvoje.workers.dev';

  // Segundo origen: refacciones Bambu Lab que surte el mayorista. NO entran
  // al carrito — el checkout aparta stock en el inventario propio y estas
  // piezas están en la bodega del mayorista, así que se piden por WhatsApp. Van
  // marcadas para que se note que es otro camino, no un botón roto.
  var AG_API = 'https://catalogo.emisha.com.mx';
  var WA = 'https://wa.me/525575639255?text=';

  // Tope de espera: si el worker no contesta en este tiempo, se da por caído
  // y se ofrece WhatsApp. Un «Cargando…» eterno se ve igual que una página
  // rota. AbortSignal.timeout no existe en navegadores viejos (Safari < 16):
  // ahí la petición sale sin tope, como antes.
  var T_LEER = 15000;     // GET de catálogo y JSON
  var T_ENVIAR = 30000;   // POST (cotizar, crear el pedido)
  function limite(ms) {
    return (window.AbortSignal && AbortSignal.timeout) ? AbortSignal.timeout(ms) : undefined;
  }

  // Para lo que va dentro de innerHTML (también entre comillas de atributo).
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // El botón de pagar solo lleva a Mercado Pago. Si el worker devolviera otra
  // cosa (configuración rota, respuesta alterada), no se sigue.
  var URL_MP = /^https:\/\/([a-z0-9-]+\.)*mercadopago\.com(\.mx)?\//;

  // Las fotos de CanalPulse salen de un Directus que redimensiona al vuelo:
  // la original pesa 15–45 KB en JPEG; a 480 px en WebP, 5–12 KB. La tarjeta
  // mide ~170–230 px, así que 480 alcanza para pantallas 2x. Si el
  // redimensionado fallara, la tarjeta vuelve a la original (ver foto()).
  var CANALPULSE = /^https:\/\/admin\.canalpulse\.com\/assets\/[0-9a-f-]+$/;
  function fotoChica(url) {
    return CANALPULSE.test(url || '') ? url + '?width=480&format=webp' : url;
  }

  // <img> de producto. La caja .prod__media ya tiene aspect-ratio 1:1 y la
  // foto va en absoluto, así que cargarla no mueve nada; width/height van
  // igual, por si la foto se usa fuera de esa caja. La primera fila de
  // tarjetas es lo más grande que se ve al abrir (el LCP): esas no esperan al
  // lazy-load, y las dos primeras van con prioridad alta.
  // alFallar: qué hacer si ni la original carga (opcional).
  function foto(url, alt, orden, alFallar) {
    var img = document.createElement('img');
    var chica = fotoChica(url);
    img.src = chica;
    img.alt = alt;
    img.width = 480;
    img.height = 480;
    img.decoding = 'async';
    if (orden != null && orden < 4) {
      img.loading = 'eager';
      if (orden < 2) img.setAttribute('fetchpriority', 'high');
    } else {
      img.loading = 'lazy';
    }
    var reintentada = chica === url;
    img.addEventListener('error', function () {
      if (!reintentada) { reintentada = true; img.src = url; return; }
      if (alFallar) alFallar();
    });
    return img;
  }

  // Modo "solo impresión 3D": lo prende la portada con
  // <div data-tienda-grid data-solo="bambu">. Deja fuera las 1,500 piezas
  // impresas del catálogo propio y enseña únicamente lo de impresora:
  // las refacciones Bambu Lab del mayorista más los hotends y placas propios.
  // /tienda/ no lleva el atributo, así que ahí sigue saliendo todo.
  // Cuando las placas entren al inventario, basta con que su SKU empiece
  // con uno de estos prefijos para que aparezcan solas.
  // 'EMI-CP-' son las placas Cold Plate, que ya viven en CanalPulse con stock:
  // sin este prefijo el catálogo vivo las trae pero la portada las esconde.
  // 'E-PLA-' y 'E-PETG-' son los filamentos propios: en CanalPulse viven con
  // el SKU con el que se publican en MercadoLibre, no con uno EMI-.
  var PREFIJOS_PROPIOS_3D = ['EMI-HE-', 'EMI-PL-', 'EMI-PLACA-', 'EMI-HOTEND-',
                             'EMI-CP-', 'E-PLA-', 'E-PETG-'];

  // A dónde lleva la tarjeta al hacerle clic. Las curadas ya traen su 'pagina'
  // en el JSON; las del catálogo vivo se resuelven por prefijo de SKU, que es
  // lo único que comparten (EMI-CP-* son las camas, EMI-HE-* las boquillas).
  // Las 1,500 piezas impresas y las del mayorista no tienen página: se quedan sin
  // enlace, igual que hoy.
  var PAGINA_POR_PREFIJO = [
    ['EMI-CP-', '/placas/'], ['EMI-PL-', '/placas/'], ['EMI-PLACA-', '/placas/'],
    ['EMI-HE-', '/hotends/'], ['EMI-HOTEND-', '/hotends/'],
    ['EMI-FIL-', '/filamentos/']
  ];

  // sku -> ficha, armado con el archivo curado. Incluye el SKU de inventario
  // ('en_inventario'), que es con el que llega la pieza del catálogo vivo.
  // Las propias que viven solo en el inventario (sin renglón en
  // propios-3d.json) y tienen ficha escrita a mano.
  var PAGINA_POR_SKU = { 'EMI-HE-FUNDA-A1': '/hotends/funda-silicona-a1/' };

  // sku -> perfil (filamento, placa, hotend, boquilla), del mismo archivo
  // curado. Lo que no está ahí se resuelve por prefijo.
  var PERFIL_POR_SKU = {};
  var PERFIL_POR_PREFIJO = [
    ['E-PLA-', 'filamento'], ['E-PETG-', 'filamento'], ['EMI-FIL-', 'filamento'],
    ['EMI-CP-', 'placa'], ['EMI-PL-', 'placa'], ['EMI-PLACA-', 'placa'],
    ['EMI-HE-', 'hotend'], ['EMI-HOTEND-', 'hotend']
  ];

  function perfilDe(p) {
    if (p.perfil) return p.perfil;
    if (PERFIL_POR_SKU[p.sku]) return PERFIL_POR_SKU[p.sku];
    for (var i = 0; i < PERFIL_POR_PREFIJO.length; i++) {
      if (p.sku.indexOf(PERFIL_POR_PREFIJO[i][0]) === 0) return PERFIL_POR_PREFIJO[i][1];
    }
    return 'refaccion';
  }

  // Las cajas de 5 y 10 kg viven en CanalPulse (se venden en MercadoLibre) pero
  // no se venden en el sitio: decisión de Hrvoje, 14 sep 2026. El worker de
  // checkout las rechaza igual, por si quedaron en un carrito guardado.
  function fueraDelSitio(p) {
    return /-(5|10)KG-/i.test(p.sku);
  }

  function paginaDe(p) {
    if (PAGINA_POR_SKU[p.sku]) return PAGINA_POR_SKU[p.sku];
    if (p.pagina) return p.pagina;
    for (var i = 0; i < PAGINA_POR_PREFIJO.length; i++) {
      if (p.sku.indexOf(PAGINA_POR_PREFIJO[i][0]) === 0) return PAGINA_POR_PREFIJO[i][1];
    }
    return '';
  }

  // Boquillas y placas propias que todavía NO viven en el inventario: hoy se
  // piden por WhatsApp. Se leen de un archivo curado a mano. Cuando entren a
  // CanalPulse con stock, el catálogo en vivo las trae solas y este archivo
  // se puede vaciar.
  function catalogoPropio3D() {
    return fetch('/assets/data/propios-3d.json', { signal: limite(T_LEER) })
      .then(function (r) { return r.ok ? r.json() : { productos: [] }; })
      .then(function (d) {
        var lista = d.productos || [];
        // El mapa se arma con TODO el archivo, incluso lo que ya vive en
        // inventario: es de ahí de donde sale la ficha de las camas, que
        // llegan del catálogo vivo con otro SKU (EMI-CP-*).
        lista.forEach(function (p) {
          // El tipo también se hereda: la pieza que llega del catálogo vivo no
          // trae perfil, y sin él se queda fuera del árbol de la portada.
          if (p.perfil) {
            PERFIL_POR_SKU[p.sku] = p.perfil;
            if (p.en_inventario) PERFIL_POR_SKU[p.en_inventario] = p.perfil;
          }
          if (!p.pagina) return;
          PAGINA_POR_SKU[p.sku] = p.pagina;
          if (p.en_inventario) PAGINA_POR_SKU[p.en_inventario] = p.pagina;
        });
        return lista.map(function (p) {
          return {
            sku: p.sku, nombre: p.nombre, detalle: p.detalle,
            precio_centavos: p.precio_centavos, imagen: p.imagen,
            perfil: p.perfil, pagina: p.pagina, wa: p.wa,
            en_inventario: p.en_inventario,
            origen: 'propio-3d', stock: 0, disponible: true
          };
        });
      })
      .catch(function () { return []; });
  }

  function esPropia3D(p) {
    for (var i = 0; i < PREFIJOS_PROPIOS_3D.length; i++) {
      if (p.sku.indexOf(PREFIJOS_PROPIOS_3D[i]) === 0) return true;
    }
    return false;
  }
  var LLAVE = 'emisha-carrito-v1';

  var catalogo = [];          // [{sku, nombre, precio_centavos, stock}]
  var porSku = {};
  var envioCfg = null;        // {centavos, gratis_desde_centavos} — lo manda el worker
  // Envío cotizado con la paquetería para ESTA dirección. Null mientras no
  // haya dirección completa (o si el worker no cotiza): ahí manda la tarifa
  // plana. Se guarda el CP con el que se cotizó para no reusarlo si lo cambian.
  var cotizacion = null;
  var cotizando = false;      // hay una cotización en vuelo
  var cotTurno = 0;           // solo cuenta la respuesta de la última que se pidió

  /* --- Estado del carrito ---------------------------------------------- */

  function cargarCarrito() {
    try {
      var c = JSON.parse(localStorage.getItem(LLAVE));
      if (c && c.carrito_id && c.lineas) {
        // Carritos de antes del 23 nov 2026: las refacciones iban con «AG-» y
        // el catálogo ya las publica sin prefijo. Se renombran para no perderlas.
        Object.keys(c.lineas).forEach(function (sku) {
          if (/^AG-/.test(sku)) {
            var nuevo = sku.replace(/^AG-/, '');
            c.lineas[nuevo] = (c.lineas[nuevo] || 0) + c.lineas[sku];
            delete c.lineas[sku];
          }
        });
        return c;
      }
    } catch (e) { /* carrito corrupto: se empieza de cero */ }
    return { carrito_id: nuevoId(), lineas: {} };  // lineas: {sku: cantidad}
  }

  function nuevoId() {
    return (crypto.randomUUID) ? crypto.randomUUID()
      : 'c-' + Date.now() + '-' + Math.random().toString(36).slice(2);
  }

  var carrito = cargarCarrito();

  function guardar() { localStorage.setItem(LLAVE, JSON.stringify(carrito)); }

  // Cambió el contenido => es OTRO intento de compra: nuevo carrito_id.
  function fijarCantidad(sku, n) {
    // Las piezas del mayorista SÍ se venden: no se apartan en CanalPulse (no son de
    // esta bodega) pero se cobran igual y el taller se las pide al mayorista con la
    // dirección del cliente. Las propias curadas siguen fuera del carrito:
    // ésas no existen en ningún inventario todavía, así que no hay qué cobrar.
    var _p = porSku[sku];
    if (_p && _p.origen === 'propio-3d') return;
    n = Math.max(0, Math.min(n, (porSku[sku] && porSku[sku].stock) || 0));
    if (n === 0) delete carrito.lineas[sku];
    else carrito.lineas[sku] = n;
    carrito.carrito_id = nuevoId();
    guardar();
    pintarCantidad(sku);
    pintarCarrito();
  }

  /* --- Utilidades ------------------------------------------------------- */

  var mxn = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' });
  function precio(centavos) { return mxn.format(centavos / 100); }

  // Las piezas del mayorista salen del mayorista en su propio paquete y pagan lo que cobra
  // el mayorista; el envío de Emisha se calcula
  // solo con lo propio. Igual que armarCarrito() del worker.
  function totalCarrito() {
    var t = 0, piezas = 0, kg = 0, propio = 0, taller = 0, agGramos = 0, hayPropio = false, hayAG = false;
    Object.keys(carrito.lineas).forEach(function (sku) {
      var p = porSku[sku];
      if (!p) return;
      var n = carrito.lineas[sku];
      t += p.precio_centavos * n;
      piezas += n;
      if (p.origen === 'ag' && p.sale_de !== 'taller') {
        hayAG = true;
        agGramos += gramosAG(p) * n;
      } else {
        hayPropio = true;
        propio += p.precio_centavos * n;
        if (p.sale_de === 'taller') taller += p.precio_centavos * n;
        kg += kgFilamento(p) * n;
      }
    });
    // Redondeado al gramo: 0.75 kg sumados en flotante dan 9.999… y no 10.
    return {
      centavos: t, piezas: piezas, kg: Math.round(kg * 1000) / 1000,
      propio: propio, taller: taller, hayPropio: hayPropio, hayAG: hayAG, agGramos: agGramos
    };
  }

  // Peso del paquete del mayorista por pieza: los kilos del rollo más carrete y caja;
  // lo demás, el bulto promedio. Mismos números que gramosEnvioAG() del worker.
  function gramosAG(p) {
    var cfg = (envioCfg && envioCfg.ag) || {};
    var kg = kgFilamento(p);
    return kg > 0 ? kg * 1000 + (cfg.empaque_filamento_g || 300) : (cfg.pieza_g || 400);
  }

  // Aproximado del envío del mayorista antes de saber el CP: DHL, primer kilo más
  // kilos extra. Con el CP, /cotizar-envio da el número de verdad (que puede
  // salir más barato por Paquete Express, o más caro en zona extendida).
  function envioAGAprox(gramos) {
    var cfg = envioCfg && envioCfg.ag;
    if (!cfg || !gramos) return 0;
    var extra = Math.max(0, Math.ceil(gramos / 1000) - 1);
    return cfg.base_centavos + extra * cfg.kg_extra_centavos;
  }

  // Lo que cobra el proveedor por mandar al taller las piezas que llegan ahí.
  // Igual que en el worker, que es el que cobra.
  function envioTaller(t) {
    var cfg = envioCfg && envioCfg.taller;
    if (!cfg || !cfg.centavos || !(t.taller > 0)) return 0;
    return cfg.gratis_desde_centavos && t.taller >= cfg.gratis_desde_centavos ? 0 : cfg.centavos;
  }

  // Con filamento el envío lo cotiza la paquetería y nunca es gratis
  // (cotizaFilamento() del worker): sin dirección no hay número que enseñar.
  function envioPorCotizar(t) {
    return !!(envioCfg && envioCfg.cotiza_filamento && t.hayPropio && t.kg > 0);
  }

  // El envío sin cotizar: lo propio con las reglas de siempre, lo del mayorista aprox.
  // `pendiente`: lo propio espera la dirección y no suma todavía.
  function envioEstimado(t) {
    var pendiente = envioPorCotizar(t);
    // Con piezas del mayorista nuestra guía se paga siempre (llegan al taller y de
    // aquí salen): sin «gratis». Igual que planaForzada() del worker (17 dic 2026).
    var propio = (t.hayPropio || t.hayAG) && !pendiente
      ? (t.hayAG ? Math.max(costoEnvio(t.propio, t.kg), (envioCfg && envioCfg.centavos) || 0) : costoEnvio(t.propio, t.kg)) : 0;
    var ag = (t.hayAG ? envioAGAprox(t.agGramos) : 0) + envioTaller(t);
    return { propio: propio, ag: ag, total: propio + ag, pendiente: pendiente };
  }

  // Kilos de filamento de una pieza: la MISMA regla que kgFilamento() del
  // worker, que es el que cobra. Emisha trae los kilos en el SKU
  // (E-PLA-M-1KG-*); Bambu Lab (mayorista, perfil 'filamento') en el nombre.
  function kgFilamento(p) {
    var s = /^E-(?:PLA|PETG)-.*-(\d+(?:\.\d+)?)KG-/i.exec(p.sku || '');
    if (s) return Number(s[1]);
    if (p.perfil !== 'filamento') return 0;
    var kg = /(\d+(?:[.,]\d+)?)\s*KG\b/i.exec(p.nombre || '');
    if (kg) return Number(kg[1].replace(',', '.'));
    var juego = /(\d+)\s*X\s*(\d+)\s*G\b/i.exec(p.nombre || '');
    if (juego) return Number(juego[1]) * Number(juego[2]) / 1000;
    return 0;
  }

  // Con 10 kg o más de filamento el envío tiene su propia tarifa, aunque el
  // subtotal pase del envío gratis.
  function envioPorFilamento(kg) {
    return !!(envioCfg && envioCfg.filamento_centavos && envioCfg.filamento_desde_kg &&
      kg >= envioCfg.filamento_desde_kg);
  }

  function etiquetaEnvio(kg) {
    return envioPorFilamento(kg)
      ? 'Envío (' + envioCfg.filamento_desde_kg + ' kg o más de filamento)'
      : 'Envío';
  }

  // Informativo: el cobro real del envío siempre lo calcula el worker.
  function costoEnvio(subtotalCentavos, kg) {
    if (envioPorFilamento(kg)) return envioCfg.filamento_centavos;
    if (!envioCfg || !envioCfg.centavos) return 0;
    if (envioCfg.gratis_desde_centavos && subtotalCentavos >= envioCfg.gratis_desde_centavos) return 0;
    return envioCfg.centavos;
  }

  /* --- Pintado ---------------------------------------------------------- */

  var grid = document.querySelector('[data-tienda-grid]');
  var soloBambu = !!(grid && grid.getAttribute('data-solo') === 'bambu');
  var aviso = document.querySelector('[data-tienda-aviso]');
  var cartBtn = document.querySelector('[data-cart-abrir]');
  var cartN = document.querySelector('[data-cart-n]');
  var cartTotal = document.querySelector('[data-cart-total]');
  var drawer = document.querySelector('[data-cart-drawer]');
  var fondo = document.querySelector('[data-cart-fondo]');
  var lineasEl = document.querySelector('[data-cart-lineas]');
  var cuentaEl = document.querySelector('[data-cart-cuenta]');

  function avisar(texto, esError) {
    if (!aviso) return;
    aviso.textContent = texto || '';
    aviso.hidden = !texto;
    aviso.classList.toggle('tienda-aviso--error', !!esError);
    // El aviso vive arriba del catálogo y el botón de pagar abajo: sin esto
    // el error queda fuera de pantalla y parece que el clic no hizo nada.
    if (texto && esError && aviso.scrollIntoView) {
      aviso.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }

  // orden: posición de la tarjeta en lo que se ve primero (0 = la primera).
  // Solo sirve para decidir qué fotos no esperan al lazy-load; sin orden,
  // lazy.
  function tarjeta(p, orden) {
    var el = document.createElement('div');
    el.className = 'prod';
    el.dataset.sku = p.sku;

    var esAG = p.origen === 'ag';
    var esPropiaWA = p.origen === 'propio-3d';
    var pocas = esPropiaWA ? '' : esAG
      ? (p.disponible
          ? (p.stock <= 3 ? '<span class="prod__pocas">Últimas ' + esc(p.stock) + '</span>' : '')
          : '<span class="prod__pocas" style="color:var(--muted)">Sobre pedido</span>')
      : (p.stock <= 3 ? '<span class="prod__pocas">Últimas ' + esc(p.stock) + '</span>' : '');

    // Las propias curadas y las del mayorista agotadas llevan enlace de WhatsApp; las
    // del mayorista con existencia se compran como cualquier otra pieza.
    var agSobrePedido = esAG && !(p.disponible && p.stock > 0);
    var acciones = (agSobrePedido || esPropiaWA)
      ? '<a class="btn btn--ghost btn--sm btn--block" data-wa target="_blank" rel="noopener"></a>'
      : '<button type="button" class="btn btn--primary btn--sm" data-agregar>Agregar</button>' +
        '<div class="prod__stepper" data-stepper hidden>' +
          '<button type="button" aria-label="Quitar una pieza" data-menos>−</button>' +
          '<span data-cantidad aria-live="polite">0</span>' +
          '<button type="button" aria-label="Agregar una pieza" data-mas>+</button>' +
        '</div>';

    // La foto y el nombre abren la página del producto cuando existe. La foto
    // va con tabindex="-1": si no, cada tarjeta gastaría dos paradas del
    // tabulador para llegar al mismo lado. El href se pone por propiedad, no
    // dentro del innerHTML, por lo mismo que el nombre: aquí no se inyecta HTML.
    var pagina = paginaDe(p);
    var etqMedia = pagina ? 'a' : 'div';
    var etqNombre = pagina ? 'a' : 'div';

    el.innerHTML =
      '<' + etqMedia + ' class="prod__media"' +
        (pagina ? ' data-ver tabindex="-1" aria-hidden="true"' : ' aria-hidden="true"') + '>' +
        '<span>' + esc(inicial(p.nombre)) + '</span>' +
      '</' + etqMedia + '>' +
      '<div class="prod__body">' +
        '<' + etqNombre + ' class="prod__nombre"' + (pagina ? ' data-ver' : '') + '></' + etqNombre + '>' +
        '<div class="prod__precio">' + precio(p.precio_centavos) + ' ' + pocas + '</div>' +
        '<div class="prod__acciones">' + acciones + '</div>' +
      '</div>';
    el.querySelector('.prod__nombre').textContent = p.nombre;  // sin inyectar HTML
    if (pagina) {
      var enlaces = el.querySelectorAll('[data-ver]');
      for (var e = 0; e < enlaces.length; e++) enlaces[e].href = pagina;
    }

    if (agSobrePedido || esPropiaWA) {
      var wa = el.querySelector('[data-wa]');
      if (esPropiaWA) {
        wa.textContent = 'Pedir por WhatsApp';
        wa.className = 'btn btn--accent btn--sm btn--block';   // las propias resaltan
        wa.href = WA + encodeURIComponent(p.wa || ('Hola, quiero: ' + p.nombre));
      } else {
        wa.textContent = p.disponible ? 'Pedir por WhatsApp' : 'Preguntar sobre pedido';
        wa.href = WA + encodeURIComponent(
          (p.disponible
            ? 'Hola, me interesa: '
            : 'Hola, ¿pueden conseguir esta pieza sobre pedido? ') +
          p.nombre + ' (' + skuPub(p.sku) + ')');
      }
      if (p.imagen) {
        var m2 = el.querySelector('.prod__media');
        m2.textContent = '';
        // Si ni la foto original carga: la inicial, no un ícono roto.
        m2.appendChild(foto(p.imagen, p.nombre, orden, function () {
          m2.textContent = inicial(p.nombre);
        }));
      }
      return el;
    }
    if (p.imagen) {
      var media = el.querySelector('.prod__media');
      media.textContent = '';
      media.appendChild(foto(p.imagen, p.nombre, orden));
    }
    el.querySelector('[data-agregar]').addEventListener('click', function () {
      fijarCantidad(p.sku, 1);
    });
    el.querySelector('[data-menos]').addEventListener('click', function () {
      fijarCantidad(p.sku, (carrito.lineas[p.sku] || 0) - 1);
    });
    el.querySelector('[data-mas]').addEventListener('click', function () {
      fijarCantidad(p.sku, (carrito.lineas[p.sku] || 0) + 1);
    });
    return el;
  }

  // Miniaturas del carrito y del buscador: la misma versión chica que la
  // tarjeta (ya está en caché), con vuelta a la original si falla.
  function miniatura(img, url) {
    var chica = fotoChica(url);
    img.src = chica;
    if (chica === url) return;
    img.onerror = function () { img.onerror = null; img.src = url; };
  }

  function inicial(nombre) {
    return (nombre || '?').trim().charAt(0).toUpperCase();
  }

  // La misma pieza puede estar pintada dos veces: en la rejilla y en el panel
  // de portada. Hay que repintar TODAS sus tarjetas, no solo la de la rejilla,
  // o al agregar desde la portada el botón se queda igual y parece que el clic
  // no hizo nada (la pieza sí entra al carrito).
  function pintarCantidad(sku) {
    var tarjetas = document.querySelectorAll('.prod[data-sku="' + sku + '"]');
    if (!tarjetas.length) return;
    var n = carrito.lineas[sku] || 0;
    var p = porSku[sku];
    for (var i = 0; i < tarjetas.length; i++) {
      var el = tarjetas[i];
      // Las piezas que se piden por WhatsApp no tienen botón de carrito ni
      // stepper: no hay cantidad que pintar y el querySelector daría null.
      var agregar = el.querySelector('[data-agregar]');
      if (!agregar) continue;
      agregar.hidden = n > 0;
      el.querySelector('[data-stepper]').hidden = n === 0;
      el.querySelector('[data-cantidad]').textContent = n;
      el.querySelector('[data-mas]').disabled = p && n >= p.stock;
    }
  }

  function pintarCarrito() {
    var t = totalCarrito();
    if (cartN) { cartN.hidden = t.piezas === 0; cartN.textContent = t.piezas; }
    if (cartTotal) cartTotal.textContent = t.piezas ? precio(t.centavos) : 'Carrito';
    pintarCajon(t);
  }

  // El cajón se repinta siempre, esté abierto o no: así abrirlo es instantáneo.
  function pintarCajon(t) {
    if (!lineasEl || !cuentaEl) return;
    lineasEl.textContent = '';

    if (!t.piezas) {
      var vacio = document.createElement('p');
      vacio.className = 'drawer__vacio';
      vacio.textContent = 'Todavía no agregas nada.';
      lineasEl.appendChild(vacio);
      cuentaEl.textContent = '';
      var pagar = drawer && drawer.querySelector('[data-pagar]');
      if (pagar) pagar.disabled = true;
      return;
    }

    Object.keys(carrito.lineas).forEach(function (sku) {
      var p = porSku[sku];
      if (p) lineasEl.appendChild(lineaCarrito(p, carrito.lineas[sku]));
    });

    var envio = envioEstimado(t);
    // Con tarifa de filamento el envío gratis no aplica: no se promete. Y
    // solo cuenta lo propio: lo del mayorista paga su envío aparte.
    var falta = t.hayPropio && !envioPorFilamento(t.kg) && envioCfg && envioCfg.gratis_desde_centavos - t.propio;
    cuentaEl.innerHTML =
      '<div><span>' + t.piezas + (t.piezas === 1 ? ' pieza' : ' piezas') + '</span><span>' + precio(t.centavos) + '</span></div>' +
      (t.hayPropio && envio.pendiente
        ? '<div><span>Envío</span><span>Se calcula con tu dirección</span></div>' : '') +
      ((t.hayPropio || t.hayAG) && !envio.pendiente
        ? '<div><span>' + esc(etiquetaEnvio(t.kg)) + '</span><span>' + (envio.propio === 0 ? 'Gratis' : precio(envio.propio)) + '</span></div>' : '') +
      (envio.propio > 0 && falta > 0 && !t.hayAG
        ? '<div class="drawer__falta"><span>Te faltan ' + precio(falta) + (t.hayAG ? ' en productos Emisha' : '') + ' para el envío gratis</span></div>' : '') +
      (t.hayAG || envio.ag > 0
        ? '<div><span>Envío del proveedor a nuestro taller' + (t.hayAG ? ' (aprox.)' : '') + '</span><span>' + precio(envio.ag) + '</span></div>' : '') +
      '<div class="drawer__total"><span>Total</span><span>' + precio(t.centavos + envio.total) +
        (envio.pendiente ? ' + envío' : '') + '</span></div>';

    var boton = drawer && drawer.querySelector('[data-pagar]');
    if (boton) boton.disabled = false;
  }

  function lineaCarrito(p, n) {
    var el = document.createElement('div');
    el.className = 'linea';
    el.innerHTML =
      (p.imagen ? '<img class="linea__img" alt="" loading="lazy" decoding="async" width="56" height="56">' : '<div class="linea__img"></div>') +
      '<div class="linea__txt">' +
        '<div class="linea__nombre"></div>' +
        '<div class="linea__fila">' +
          '<div class="prod__stepper">' +
            '<button type="button" aria-label="Quitar una pieza" data-menos>−</button>' +
            '<span data-cantidad>' + esc(n) + '</span>' +
            '<button type="button" aria-label="Agregar una pieza" data-mas>+</button>' +
          '</div>' +
          '<span class="linea__precio">' + precio(p.precio_centavos * n) + '</span>' +
        '</div>' +
      '</div>';
    el.querySelector('.linea__nombre').textContent = p.nombre;
    if (p.imagen) miniatura(el.querySelector('.linea__img'), p.imagen);
    el.querySelector('[data-menos]').addEventListener('click', function () {
      fijarCantidad(p.sku, (carrito.lineas[p.sku] || 0) - 1);
    });
    var mas = el.querySelector('[data-mas]');
    mas.disabled = n >= p.stock;
    mas.addEventListener('click', function () {
      fijarCantidad(p.sku, (carrito.lineas[p.sku] || 0) + 1);
    });
    return el;
  }

  /* --- Abrir y cerrar el cajón ------------------------------------------ */

  function abrirCajon() {
    if (!drawer) return;
    drawer.hidden = false;
    if (fondo) fondo.hidden = false;
    if (cartBtn) cartBtn.setAttribute('aria-expanded', 'true');
    document.body.style.overflow = 'hidden';
    var cerrar = drawer.querySelector('[data-cart-cerrar]');
    if (cerrar) cerrar.focus();
  }

  function cerrarCajon() {
    if (!drawer) return;
    drawer.hidden = true;
    if (fondo) fondo.hidden = true;
    if (cartBtn) { cartBtn.setAttribute('aria-expanded', 'false'); cartBtn.focus(); }
    document.body.style.overflow = '';
  }

  if (cartBtn) cartBtn.addEventListener('click', abrirCajon);
  if (fondo) fondo.addEventListener('click', cerrarCajon);
  if (drawer) {
    drawer.querySelector('[data-cart-cerrar]').addEventListener('click', cerrarCajon);
  }
  document.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape' && drawer && !drawer.hidden) cerrarCajon();
  });

  /* --- Catálogo --------------------------------------------------------- */

  // Si el mayorista no contesta, la tienda propia tiene que abrir igual: por eso el
  // catch devuelve una lista vacía en vez de tumbar el Promise.all.
  // sku -> slug de su ficha en /refacciones/ (lo escribe gen-refacciones.py).
  // Si no carga, las tarjetas del mayorista solo se quedan sin enlace.
  function slugsFichas() {
    return fetch('/assets/data/refacciones-slugs.json', { signal: limite(T_LEER) })
      .then(function (r) { return r.ok ? r.json() : {}; })
      .catch(function () { return {}; });
  }

  function catalogoAG() {
    var pSlugs = slugsFichas();
    return fetch(AG_API + '/productos', { signal: limite(T_LEER) })
      .then(function (r) { return r.ok ? r.json() : { productos: [] }; })
      .then(function (d) { return pSlugs.then(function (slugs) { return [d, slugs || {}]; }); })
      .then(function (par) {
        var d = par[0], slugs = par[1];
        return (d.productos || []).map(function (p) {
          return {
            // La ficha con foto, compatibilidad y para qué sirve: el clic en
            // la tarjeta lleva ahí (antes las piezas del mayorista no abrían nada).
            pagina: slugs[p.sku] ? '/refacciones/' + slugs[p.sku] + '/' : '',
            // 'taller' = sale de nuestro taller en nuestro paquete (paga el
            // envío propio, no el del proveedor). Igual que armarCarrito().
            sale_de: p.sale_de || null,
            sku: p.sku,
            nombre: p.nombre,
            precio_centavos: p.precio_centavos,
            stock: p.stock,
            imagen: p.imagen,
            origen: 'ag',
            marca: p.marca || null,
            disponible: !!p.disponible,
            perfil: p.perfil
          };
        });
      })
      // null (no []) = el catálogo del mayorista NO contestó: no es lo mismo
      // que «no hay piezas», y con [] se borraban del carrito guardado.
      .catch(function () { return null; });
  }

  // GET de JSON con tope de espera. Un 5xx cuenta como falla: sin esto, un
  // error del worker se pintaba como «no hay piezas».
  function leerJSON(url) {
    return fetch(url, { signal: limite(T_LEER) }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    });
  }

  // Los tres orígenes se piden a la vez, pero no se esperan entre sí: lo
  // propio (checkout + archivo curado) es lo primero de la rejilla y se pinta
  // en cuanto llega; lo del mayorista va al final del catálogo y se suma cuando conteste.
  // Así la primera fila (lo más grande que se ve al abrir) no espera a un
  // servidor que ni siquiera sale en ella.
  var pintado = false;     // ¿la rejilla ya enseña tarjetas de verdad?

  function cargarCatalogo() {
    if (!grid) return;
    var pAG = catalogoAG();             // nunca rechaza: si AG cae, []
    Promise.all([
      leerJSON(API + '/productos'),
      catalogoPropio3D()   // siempre: de aquí sale el mapa de fichas
    ])
      .then(function (par) {
        armarPropio(par[0], par[1]);
        if (catalogo.length) {
          pintado = true;
          pintarGrid();
          pintarCarrito();   // sin las piezas de AG todavía; se repinta abajo
          cargarDestacados();
        }
        return pAG;
      })
      .then(function (ag) {
        var agCayo = ag === null;
        sumarAG(ag || []);
        limpiarCarrito(agCayo);
        if (!catalogo.length) {
          grid.innerHTML = '<p class="muted">Por ahora no hay piezas disponibles en línea. ' +
            'Encuéntranos en la <a href="https://www.mercadolibre.com.mx/tienda/emisha" ' +
            'target="_blank" rel="noopener">tienda oficial de MercadoLibre</a>.</p>';
          ocultarDestacados();
          return;
        }
        if (pintado) {
          extenderGrid();
        } else {
          pintado = true;
          pintarGrid();
          cargarDestacados();
        }
        pintarCarrito();
        // Sin el mayorista no se sabe qué piezas del enlace existen: el
        // ?carrito= se queda en la barra para que recargar lo vuelva a armar.
        if (!agCayo) carritoDeUrl();
        agregarDeUrl();
        // Necesita porSku completo (mayorista incluido) para contar solo lo que hay.
        cargarCategorias();
      })
      .catch(function (e) {
        if (window.console) console.error('[tienda] no se pudo armar el catálogo:', e);
        grid.textContent = '';
        var msg = document.createElement('p');
        msg.className = 'muted';
        var lento = e && e.name === 'TimeoutError';
        msg.innerHTML = (lento
          ? 'El catálogo está tardando más de lo normal. '
          : 'No pudimos cargar el catálogo. ') +
          'Recarga la página en un momento o pídenos lo que buscas por ' +
          '<a href="https://wa.me/525575639255" target="_blank" rel="noopener">WhatsApp</a>.';
        grid.appendChild(msg);
        ocultarDestacados();
      });
  }

  // Lo que manda el worker de checkout + las piezas curadas, sin el mayorista.
  function armarPropio(datos, curadas) {
    // Las tarjetas curadas solo se pintan en la portada; en /tienda/ el
    // archivo se leyó nada más por el mapa de fichas.
    var propias = soloBambu ? curadas : [];
    envioCfg = datos.envio || null;
    var vendibles = (datos.productos || []).filter(function (p) {
      return !(p.stock <= 0 || fueraDelSitio(p));
    });
    catalogo = vendibles.filter(function (p) {
      return soloBambu ? esPropia3D(p) : true;
    });
    // Una pieza que el inventario ya publica NO se vuelve a pintar desde el
    // archivo curado: se enseñaba dos veces, una comprable y otra con botón
    // de WhatsApp. Se compara contra el catálogo vivo en vez de contra una
    // lista escrita a mano porque el SKU de inventario puede ser otro
    // (las camas llegan como EMI-CP-*, las boquillas A1 como EMI-HE-HS-*):
    // 'en_inventario' dice con cuál sale publicada.
    // Cuenta TODO el inventario, agotados incluidos: si solo contaran los
    // que tienen stock, un color agotado salía del catálogo vivo y volvía
    // a entrar por aquí como tarjeta de WhatsApp.
    var yaVivas = {};
    (datos.productos || []).forEach(function (p) { yaVivas[p.sku] = true; });
    propias = propias.filter(function (p) {
      return !yaVivas[p.sku] && !(p.en_inventario && yaVivas[p.en_inventario]);
    });

    // Lo propio primero: es lo de Emisha, y es donde está el margen.
    // Después las piezas curadas a mano, y hasta el final las del mayorista.
    catalogo = catalogo.concat(propias);
    porSku = {};
    // El nombre normalizado se calcula UNA vez: el buscador corre en cada
    // tecla sobre 1500 productos y no puede estar quitando acentos ahí.
    // Lo que la portada no pinta (no es de impresión 3D) sí entra a porSku,
    // marcado «oculto»: un enlace ?carrito= que arma el taller puede traerlo
    // y antes se perdía sin avisar. No sale en rejilla, buscador ni conteos.
    vendibles.forEach(function (p) { p.oculto = true; porSku[p.sku] = p; });
    catalogo.forEach(function (p) { p.oculto = false; porSku[p.sku] = p; p._busca = buscable(p); });
  }

  // Lo del mayorista va al final: lo que ya está pintado sigue siendo el principio de la
  // lista, así que no hace falta repintar (ver extenderGrid).
  function sumarAG(ag) {
    ag.forEach(function (p) { porSku[p.sku] = p; p._busca = buscable(p); });
    catalogo = catalogo.concat(ag);
  }

  // Piezas del carrito que ya no existen, se quedaron sin stock, o son
  // propias curadas (que nunca debieron entrar): fuera. Solo con el catálogo
  // completo: antes de que llegue el mayorista, sus piezas parecerían inexistentes.
  function limpiarCarrito(agCayo) {
    var huboCambio = false;
    Object.keys(carrito.lineas).forEach(function (sku) {
      var p = porSku[sku];
      // Mayorista caído: lo que no se reconoce puede ser suyo; se conserva.
      if (!p && agCayo) return;
      if (!p || p.origen === 'propio-3d' || (p.origen === 'ag' && !(p.disponible && p.stock > 0))) {
        delete carrito.lineas[sku]; huboCambio = true;
      }
    });
    if (huboCambio) { carrito.carrito_id = nuevoId(); guardar(); }
  }

  // ?carrito=SKU,SKU:2 — un carrito que arma el taller para mandarlo por
  // WhatsApp. REEMPLAZA lo que hubiera (es el pedido de esa persona) y abre
  // el cajón. Entra solo lo que hoy se puede comprar, topado al stock; lo
  // demás se ignora. El parámetro se quita de la barra para que recargar
  // no deshaga los cambios que haga el cliente.
  // El SKU que ve la gente (links de WhatsApp, fichas): sin el prefijo
  // interno «AG-». Nunca se dice de qué mayorista sale una pieza.
  function skuPub(sku) { return String(sku || '').replace(/^(AG|MM)-/i, ''); }
  // De un SKU público (o interno, de links viejos) a la pieza del catálogo.
  function piezaDe(sku) {
    var s = String(sku || '').trim(), sin = s.replace(/^(AG|MM)-/i, '');
    return porSku[s] || porSku[sin] || porSku[sin.toUpperCase()] || porSku['AG-' + sin] || null;
  }

  function carritoDeUrl() {
    var crudo = null;
    try { crudo = new URLSearchParams(window.location.search).get('carrito'); } catch (e) { return; }
    if (!crudo) return;
    var antes = Object.keys(carrito.lineas);
    var lineas = {};
    crudo.split(',').forEach(function (par) {
      var m = /^\s*([^:\s]+)(?::(\d+))?\s*$/.exec(par);
      var p = m && piezaDe(m[1]);
      if (!p || p.origen === 'propio-3d' || (p.origen === 'ag' && !(p.disponible && p.stock > 0))) return;
      var n = Math.min((lineas[p.sku] || 0) + parseInt(m[2] || '1', 10), p.stock || 0);
      if (n > 0) lineas[p.sku] = n;
    });
    try {
      var u = new URL(window.location.href);
      u.searchParams.delete('carrito');
      history.replaceState(null, '', u.pathname + u.search + u.hash);
    } catch (e) { /* sin URL/history: se queda en la barra, no pasa nada */ }
    if (!Object.keys(lineas).length) return;
    carrito.lineas = lineas;
    carrito.carrito_id = nuevoId();
    guardar();
    antes.concat(Object.keys(lineas)).forEach(pintarCantidad);
    pintarCarrito();
    abrirCajon();
  }

  // ?agregar=SKU — el botón «Agregar al carrito» de las fichas estáticas
  // (/filamentos/…). A diferencia de ?carrito=, SUMA una pieza a lo que ya
  // hubiera y abre el cajón. Si la pieza ya no se puede comprar (agotada o
  // fuera del catálogo vivo) se avisa en vez de abrir un cajón sin ella. El
  // parámetro se quita para que recargar no sume otra.
  function agregarDeUrl() {
    var sku = null;
    try { sku = new URLSearchParams(window.location.search).get('agregar'); } catch (e) { return; }
    if (!sku) return;
    try {
      var u = new URL(window.location.href);
      u.searchParams.delete('agregar');
      history.replaceState(null, '', u.pathname + u.search + u.hash);
    } catch (e) { /* sin URL/history: se queda en la barra */ }
    var p = piezaDe(sku);
    if (p) sku = p.sku;
    if (!p || p.origen === 'propio-3d' || !(p.stock > 0)) {
      avisar('Ese producto está agotado por ahora. Escríbenos por WhatsApp y te avisamos cuando vuelva.', true);
      return;
    }
    fijarCantidad(sku, (carrito.lineas[sku] || 0) + 1);
    abrirCajon();
  }

  /* --- Categorías -------------------------------------------------------- */
  /* El inventario no manda categorías, así que el árbol se deriva de los
     nombres (herramientas/categorizar.py) y se publica como JSON estático.
     Si el archivo no carga, la tienda sigue funcionando sin barra lateral. */

  var catsLista = document.querySelector('[data-cats-lista]');
  var catsToggle = document.querySelector('[data-cats-toggle]');
  var cuentaEl2 = document.querySelector('[data-cuenta]');
  var arbol = [];
  var catActiva = null;    // {nombre, skus:{sku:true}, boton, slug}
  var catsPorSlug = {};    // slug -> {cat, padre, sub}: para abrir ?cat= al cargar
  var catDeUrlAplicada = false;

  if (catsToggle && catsLista) {
    // En móvil la lista arranca cerrada; en escritorio siempre se ve.
    if (window.matchMedia('(max-width: 900px)').matches) catsLista.hidden = true;
    catsToggle.addEventListener('click', function () {
      catsLista.hidden = !catsLista.hidden;
      catsToggle.setAttribute('aria-expanded', String(!catsLista.hidden));
    });
  }

  function cargarCategorias() {
    if (!catsLista) return Promise.resolve();
    return fetch('/assets/data/categorias.json', { signal: limite(T_LEER) })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        arbol = soloBambu ? [] : (d.categorias || []);
        arbol = arbol.concat(categoriasPorTipo());
        pintarCategorias();
      })
      .catch(function () { /* sin categorías: la tienda sigue siendo usable */ });
  }

  // categorias.json lo genera categorizar.py sobre el inventario propio, así
  // que ni las piezas del mayorista ni las curadas a mano salen en ninguna rama. En
  // la portada el árbol se arma aquí: arriba el TIPO de pieza, que es como
  // busca el cliente ("necesito una boquilla"), y adentro la marca.
  var NOMBRE_PERFIL = {
    placa: 'Placas de impresión',
    boquilla: 'Boquillas',
    hotend: 'Hotends',
    filamento: 'Filamentos',
    ams: 'AMS',
    mantenimiento: 'Mantenimiento',
    refaccion: 'Refacciones',
    impresora: 'Impresoras'
  };

  // La marca es un dato, no una promesa: las piezas Emisha se arman con
  // componentes de importación, así que aquí NO se dice quién las fabrica.
  var MARCA = { 'propio-3d': 'Emisha', ag: 'Bambu Lab' };
  // Refacciones del catálogo de piezas: la marca del fabricante de la pieza.
  var MARCA_AG = { BAM: 'Bambu Lab', CRE: 'Creality', ANY: 'Anycubic' };

  function categoriasPorTipo() {
    var porTipo = {};
    catalogo.forEach(function (p) {
      var marca = p.origen === 'ag' ? (MARCA_AG[p.marca] || 'Bambu Lab') : MARCA[p.origen];
      // En la portada, lo propio de impresión 3D que ya vive en CanalPulse
      // (filamentos, camas, boquillas) es Emisha igual que su tarjeta curada:
      // sin esto, al entrar al inventario desaparecía de su categoría.
      if (!marca && soloBambu && !p.origen && esPropia3D(p)) marca = 'Emisha';
      if (!marca) return;                     // el catálogo propio ya trae árbol
      var t = perfilDe(p);
      (porTipo[t] = porTipo[t] || {});
      (porTipo[t][marca] = porTipo[t][marca] || []).push(p.sku);
    });

    return Object.keys(porTipo).map(function (t) {
      var subs = Object.keys(porTipo[t]).map(function (m) {
        return { slug: t + '-' + m.toLowerCase().replace(/\s+/g, '-'),
                 nombre: m, skus: porTipo[t][m] };
      });
      return { slug: 'tipo-' + t, nombre: NOMBRE_PERFIL[t] || t, subcategorias: subs };
    });
  }

  function conjunto(skus) {
    var m = {};
    for (var i = 0; i < skus.length; i++) m[skus[i]] = true;
    return m;
  }

  // Solo se cuentan las piezas con stock: una categoría que dice 70 y enseña 3
  // se siente rota.
  function cuantasHay(skus) {
    var n = 0;
    for (var i = 0; i < skus.length; i++) if (porSku[skus[i]] && !porSku[skus[i]].oculto) n++;
    return n;
  }

  function pintarCategorias() {
    catsLista.textContent = '';

    var todo = document.createElement('button');
    todo.type = 'button';
    todo.className = 'cats__btn cats__todo';
    todo.innerHTML = 'Todo el catálogo <b>' + catalogo.length + '</b>';
    todo.addEventListener('click', function () { elegirCategoria(null); });
    catsLista.appendChild(todo);

    // El JSON viene en el orden en que las reglas las fueron creando: para
    // buscar con la vista, alfabético es lo predecible.
    var ordenadas = arbol.slice().sort(function (a, b) {
      return a.nombre.localeCompare(b.nombre, 'es');
    });
    ordenadas.forEach(function (cat) {
      var skusCat = [];
      cat.subcategorias.forEach(function (s) { skusCat = skusCat.concat(s.skus); });
      var nCat = cuantasHay(skusCat);
      if (!nCat) return;                       // categoría sin stock: no se pinta

      var grupo = document.createElement('div');
      grupo.className = 'cats__grupo';

      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cats__btn';
      btn.setAttribute('aria-expanded', 'false');
      btn.innerHTML =
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>' +
        '<span></span><b>' + nCat + '</b>';
      btn.querySelector('span').textContent = cat.nombre;

      var sub = document.createElement('ul');
      sub.className = 'cats__sub';
      sub.hidden = true;

      cat.subcategorias.slice().sort(function (a, b) {
        return a.nombre.localeCompare(b.nombre, 'es');
      }).forEach(function (s) {
        var n = cuantasHay(s.skus);
        if (!n) return;
        var li = document.createElement('li');
        var b = document.createElement('button');
        b.type = 'button';
        b.innerHTML = '<span></span><b>' + n + '</b>';
        b.querySelector('span').textContent = s.nombre;
        var elegidaSub = { nombre: cat.nombre + ' · ' + s.nombre, skus: conjunto(s.skus), boton: b, slug: s.slug };
        catsPorSlug[s.slug] = { cat: elegidaSub, padre: btn, sub: sub };
        b.addEventListener('click', function () { elegirCategoria(elegidaSub); });
        li.appendChild(b);
        sub.appendChild(li);
      });

      var elegidaCat = { nombre: cat.nombre, skus: conjunto(skusCat), boton: btn, slug: cat.slug };
      catsPorSlug[cat.slug] = { cat: elegidaCat, padre: btn, sub: sub };
      btn.addEventListener('click', function () {
        var abierto = btn.getAttribute('aria-expanded') === 'true';
        btn.setAttribute('aria-expanded', String(!abierto));
        sub.hidden = abierto;
        elegirCategoria(elegidaCat);
      });

      grupo.appendChild(btn);
      grupo.appendChild(sub);
      catsLista.appendChild(grupo);
    });

    aplicarCategoriaDeUrl();
  }

  // Un enlace con ?cat=<slug> (p. ej. /?cat=filamento-emisha) abre la tienda
  // ya en esa categoría: así se le puede mandar a alguien sin instrucciones.
  // Solo la primera vez que se pinta el árbol; después manda el clic.
  function aplicarCategoriaDeUrl() {
    if (catDeUrlAplicada) return;
    catDeUrlAplicada = true;
    var slug = null;
    try { slug = new URLSearchParams(window.location.search).get('cat'); } catch (e) { return; }
    var hit = slug && catsPorSlug[slug];
    if (!hit) return;
    hit.padre.setAttribute('aria-expanded', 'true');
    hit.sub.hidden = false;
    elegirCategoria(hit.cat);
    // En móvil elegirCategoria ya baja al catálogo; en escritorio se baja aquí.
    if (!window.matchMedia('(max-width: 900px)').matches && cuentaEl2 && cuentaEl2.scrollIntoView) {
      cuentaEl2.scrollIntoView({ block: 'start' });
    }
  }

  function elegirCategoria(cat) {
    catActiva = cat;
    catsLista.querySelectorAll('.es-activa').forEach(function (e) { e.classList.remove('es-activa'); });
    if (cat && cat.boton) cat.boton.classList.add('es-activa');
    // La categoría queda en la URL (?cat=) para poder compartir el enlace.
    // replaceState y no pushState: elegir categorías no llena el botón "atrás".
    try {
      var u = new URL(window.location.href);
      if (cat && cat.slug) u.searchParams.set('cat', cat.slug);
      else u.searchParams.delete('cat');
      window.history.replaceState(window.history.state, '', u.toString());
    } catch (e) { /* sin History API: la tienda funciona igual, sin enlace */ }
    // Elegir categoría con una búsqueda puesta confunde: se limpia.
    if (buscarEl && buscarEl.value) { buscarEl.value = ''; filtro = ''; if (limpiarEl) limpiarEl.hidden = true; }
    pintarGrid();
    if (catsLista && window.matchMedia('(max-width: 900px)').matches) {
      catsLista.hidden = true;
      if (catsToggle) catsToggle.setAttribute('aria-expanded', 'false');
      var main = document.querySelector('[data-tienda-grid]');
      if (main && main.scrollIntoView) main.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  var limpiarCuenta = document.querySelector('[data-cuenta-limpiar]');
  if (limpiarCuenta) {
    limpiarCuenta.addEventListener('click', function () {
      if (buscarEl) { buscarEl.value = ''; filtro = ''; }
      if (limpiarEl) limpiarEl.hidden = true;
      elegirCategoria(null);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  }

  /* --- Selección de portada ---------------------------------------------- */

  // El archivo se pide desde el arranque, junto con el catálogo: en /tienda/
  // el panel es lo primero que se ve, y antes esperaba a que terminara todo.
  // El panel ya viene pintado en el HTML con tarjetas vacías del mismo
  // tamaño, para que al llenarse no empuje la rejilla.
  var panelDestacados = soloBambu ? null : document.querySelector('[data-destacados]');
  var destacadosJSON = panelDestacados
    ? fetch('/assets/data/destacados.json', { signal: limite(T_LEER) })
        .then(function (r) { return r.ok ? r.json() : null; })
        .catch(function () { return null; })
    : null;
  // Con ?cat= la tienda abre filtrada y el panel no se enseña: mejor que no
  // aparezca para luego irse.
  try {
    if (panelDestacados && new URLSearchParams(window.location.search).get('cat')) {
      panelDestacados.hidden = true;
    }
  } catch (e) { /* sin URLSearchParams: el panel se queda */ }

  function ocultarDestacados() {
    if (panelDestacados) panelDestacados.hidden = true;
  }

  function cargarDestacados() {
    if (!panelDestacados) return Promise.resolve();
    var panel = panelDestacados;
    return destacadosJSON.then(function (d) {
      // Precio, stock e imagen SIEMPRE del catálogo vivo: el archivo solo
      // dice qué SKUs enseñar, nunca cuánto cuestan.
      var piezas = ((d && d.skus) || []).map(function (s) { return porSku[s]; })
        .filter(function (p) { return p && p.stock > 0 && !p.oculto; });
      if (!piezas.length) { ocultarDestacados(); return; }   // sin destacados: sin panel
      panel.querySelector('[data-destacados-titulo]').textContent = d.titulo || 'Selección Emisha';
      panel.querySelector('[data-destacados-sub]').textContent = d.subtitulo || '';
      var fila = panel.querySelector('[data-destacados-fila]');
      fila.textContent = '';
      piezas.forEach(function (p, i) { fila.appendChild(tarjeta(p, i)); });
      piezas.forEach(function (p) { pintarCantidad(p.sku); });
      panel.dataset.listo = '1';
      actualizarPortada();
    });
  }

  // La portada solo tiene sentido sin filtro: si el cliente ya buscó o eligió
  // categoría, estorba.
  function actualizarPortada() {
    var panel = panelDestacados;
    if (!panel) return;
    // Aún con las tarjetas vacías: si el cliente ya buscó, se va igual.
    if (!panel.dataset.listo) { if (catActiva || filtro) panel.hidden = true; return; }
    panel.hidden = !!(catActiva || filtro);
  }

  /* --- Buscador y pintado del catálogo ---------------------------------- */
  /* Son 1500+ piezas: pintarlas todas de golpe cuesta segundos en un celular.
     Se pintan por tandas y el buscador filtra sobre el arreglo, no sobre el DOM. */

  var TANDA = 48;
  var buscarEl = document.querySelector('[data-buscar]');
  var sugEl = document.querySelector('[data-sugerencias]');
  var limpiarEl = document.querySelector('[data-buscar-limpiar]');
  var filtro = '';
  var mostrados = 0;
  var resultado = [];
  var marcada = -1;

  // Nombre + SKU público (sin «AG-»): el cliente manda el SKU por WhatsApp
  // y hay que poder pegarlo en el buscador.
  function buscable(p) {
    return normaliza(p.nombre + ' ' + String(p.sku || '').replace(/^AG-/, ''));
  }

  function normaliza(s) {
    return (s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  }

  // Todas las palabras tienen que aparecer: "caja tornillo" no es lo mismo
  // que "caja" ni que "tornillo".
  function coincide(p, palabras) {
    for (var i = 0; i < palabras.length; i++) {
      if (p._busca.indexOf(palabras[i]) === -1) return false;
    }
    return true;
  }

  function filtrar() {
    var base = catActiva
      ? catalogo.filter(function (p) { return catActiva.skus[p.sku]; })
      : catalogo;
    if (!filtro) return base;
    var palabras = filtro.split(/\s+/).filter(Boolean);
    return base.filter(function (p) { return coincide(p, palabras); });
  }

  function pintarGrid() {
    if (!grid) return;
    resultado = filtrar();
    mostrados = 0;
    actualizarPortada();
    actualizarCuenta();
    grid.textContent = '';
    if (!resultado.length) {
      grid.innerHTML = '<p class="muted">Ninguna pieza coincide con esa búsqueda. ' +
        'Prueba con menos palabras.</p>';
      return;
    }
    pintarTanda();
  }

  // El mayorista llegó después de pintar lo propio. Como va al final del catálogo, lo
  // ya pintado sigue siendo el principio del resultado: solo se completa la
  // primera tanda y se corrige el «Ver más». Repintar todo recargaría las
  // fotos y movería la página bajo el dedo del cliente.
  function extenderGrid() {
    if (!grid) return;
    resultado = filtrar();
    actualizarCuenta();
    if (!mostrados) { pintarGrid(); return; }   // decía «ninguna coincide»
    pintarTanda(Math.max(mostrados, TANDA));
  }

  function actualizarCuenta() {
    if (!cuentaEl2) return;
    var hay = !!(catActiva || filtro);
    cuentaEl2.hidden = !hay;
    if (!hay) return;
    cuentaEl2.querySelector('[data-cuenta-titulo]').textContent =
      catActiva ? catActiva.nombre : 'Resultados';
    cuentaEl2.querySelector('[data-cuenta-n]').textContent =
      resultado.length + (resultado.length === 1 ? ' pieza' : ' piezas');
    cuentaEl2.querySelector('[data-cuenta-limpiar]').hidden = false;
  }

  // tope: hasta qué posición pintar; sin él, una tanda más.
  function pintarTanda(tope) {
    var hasta = Math.min(typeof tope === 'number' ? tope : mostrados + TANDA, resultado.length);
    if (hasta < mostrados) hasta = mostrados;
    // En /tienda/ las fotos con prioridad alta son las del panel de arriba;
    // la rejilla, debajo, solo se salta el lazy-load en su primera fila.
    var corrimiento = (panelDestacados && !panelDestacados.hidden) ? 2 : 0;
    var trozo = document.createDocumentFragment();
    for (var i = mostrados; i < hasta; i++) trozo.appendChild(tarjeta(resultado[i], i + corrimiento));
    var boton = grid.querySelector('[data-ver-mas]');
    if (boton) boton.remove();
    grid.appendChild(trozo);
    for (var j = mostrados; j < hasta; j++) pintarCantidad(resultado[j].sku);
    mostrados = hasta;
    if (mostrados < resultado.length) grid.appendChild(botonVerMas());
  }

  function botonVerMas() {
    var envoltura = document.createElement('div');
    envoltura.dataset.verMas = '';
    envoltura.style.gridColumn = '1/-1';
    envoltura.style.textAlign = 'center';
    envoltura.style.padding = '10px 0 4px';
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn btn--ghost';
    b.textContent = 'Ver más (' + (resultado.length - mostrados) + ' piezas)';
    b.addEventListener('click', function () { pintarTanda(); });
    envoltura.appendChild(b);
    return envoltura;
  }

  /* --- Autocompletado ---------------------------------------------------- */

  function sugerir() {
    if (!sugEl) return;
    var q = normaliza(buscarEl.value.trim());
    if (q.length < 2) return ocultarSugerencias();
    var palabras = q.split(/\s+/).filter(Boolean);
    var top = [];
    for (var i = 0; i < catalogo.length && top.length < 8; i++) {
      if (coincide(catalogo[i], palabras)) top.push(catalogo[i]);
    }
    sugEl.textContent = '';
    marcada = -1;
    if (!top.length) {
      sugEl.innerHTML = '<li class="buscador__vacio">Sin coincidencias</li>';
    } else {
      top.forEach(function (p) {
        var li = document.createElement('li');
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'buscador__op';
        b.setAttribute('role', 'option');
        b.innerHTML = (p.imagen ? '<img alt="" loading="lazy" decoding="async" width="38" height="38">' : '') +
          '<span></span><b>' + precio(p.precio_centavos) + '</b>';
        b.querySelector('span').textContent = p.nombre;
        if (p.imagen) miniatura(b.querySelector('img'), p.imagen);
        b.addEventListener('click', function () {
          buscarEl.value = p.nombre;
          aplicarFiltro(p.nombre);
          ocultarSugerencias();
        });
        li.appendChild(b);
        sugEl.appendChild(li);
      });
    }
    sugEl.hidden = false;
    buscarEl.setAttribute('aria-expanded', 'true');
  }

  function ocultarSugerencias() {
    if (!sugEl) return;
    sugEl.hidden = true;
    marcada = -1;
    if (buscarEl) buscarEl.setAttribute('aria-expanded', 'false');
  }

  function mover(paso) {
    var ops = sugEl.querySelectorAll('.buscador__op');
    if (!ops.length) return;
    if (marcada >= 0) ops[marcada].removeAttribute('aria-selected');
    marcada = (marcada + paso + ops.length) % ops.length;
    ops[marcada].setAttribute('aria-selected', 'true');
    ops[marcada].scrollIntoView({ block: 'nearest' });
  }

  function aplicarFiltro(texto) {
    filtro = normaliza(texto.trim());
    if (limpiarEl) limpiarEl.hidden = !texto;
    pintarGrid();
  }

  if (buscarEl) {
    var espera;
    buscarEl.addEventListener('input', function () {
      clearTimeout(espera);
      var v = buscarEl.value;
      espera = setTimeout(function () { aplicarFiltro(v); sugerir(); }, 140);
    });
    buscarEl.addEventListener('keydown', function (ev) {
      if (sugEl.hidden) return;
      if (ev.key === 'ArrowDown') { ev.preventDefault(); mover(1); }
      else if (ev.key === 'ArrowUp') { ev.preventDefault(); mover(-1); }
      else if (ev.key === 'Enter' && marcada >= 0) {
        ev.preventDefault();
        sugEl.querySelectorAll('.buscador__op')[marcada].click();
      } else if (ev.key === 'Escape') { ocultarSugerencias(); }
    });
    buscarEl.addEventListener('blur', function () { setTimeout(ocultarSugerencias, 140); });
  }
  if (limpiarEl) {
    limpiarEl.addEventListener('click', function () {
      buscarEl.value = '';
      aplicarFiltro('');
      ocultarSugerencias();
      buscarEl.focus();
    });
  }

  /* --- Checkout --------------------------------------------------------- */
  /* "Pagar" abre el diálogo de datos de envío; el POST al worker sale del
     submit del formulario. Los datos se recuerdan en localStorage para que
     un reintento (o la próxima compra) no obligue a teclear todo otra vez. */

  var DATOS = 'emisha-datos-envio-v1';
  var CAMPOS = ['nombre', 'email', 'telefono', 'calle', 'colonia', 'cp', 'ciudad', 'estado', 'referencias'];

  var botonPagar = document.querySelector('[data-pagar]');
  var dialogo = document.querySelector('[data-checkout]');
  var formulario = dialogo && dialogo.querySelector('[data-checkout-form]');

  if (botonPagar && dialogo && formulario) {
    botonPagar.addEventListener('click', abrirCheckout);
    formulario.addEventListener('submit', function (ev) {
      ev.preventDefault();
      pagar(leerFormulario());
    });
    dialogo.querySelector('[data-cerrar]').addEventListener('click', cerrarCheckout);
    // «¿Cómo nos encontraste?»: el detalle solo cuando sirve (quién, cuál «otro»).
    formulario.addEventListener('change', function (ev) {
      if (ev.target.name !== 'referencia') return;
      var caja = formulario.querySelector('[data-referencia-detalle]');
      if (caja) caja.hidden = !(ev.target.value === 'otro' || ev.target.value === 'recomendacion');
    });
  }

  function abrirCheckout() {
    var t = totalCarrito();
    if (!t.piezas) return;
    cerrarCajon();          // el cajón estorba detrás del diálogo
    avisar('');
    prellenar();
    cpUltimo = '';
    buscarCp();             // datos recordados: resolver el CP sin que teclee
    cotizacion = null;
    pintarResumen();
    if (dialogo.showModal) dialogo.showModal();
    else dialogo.setAttribute('open', '');
  }

  /* El resumen del diálogo. El envío sale de la cotización real cuando ya la
     hay; mientras tanto, de la tarifa plana. Se vuelve a pintar solo, así que
     el cliente ve el precio cambiar en cuanto termina su dirección. */
  function pintarResumen() {
    var t = totalCarrito();
    var cot = cotizacion && cotizacion.cp === cpActual() ? cotizacion : null;
    var est = envioEstimado(t);
    var ePropio = cot ? cot.propio : est.propio;
    var eAG = cot ? cot.ag : est.ag;
    var e = ePropio + eAG;
    // Filamento sin cotización completa todavía: no se enseña un número que
    // luego cambie, se dice que sale con la dirección.
    var pendiente = est.pendiente && !(cot && cot.completa);
    var etiqueta = cot && cot.paqueteria
      ? 'Envío · ' + cot.paqueteria + (cot.dias ? ' · ' + cot.dias + (cot.dias === 1 ? ' día' : ' días') : '')
      : etiquetaEnvio(t.kg);
    var etiquetaAG = cot && cot.agPaq ? 'Envío del proveedor a nuestro taller · ' + cot.agPaq : 'Envío del proveedor a nuestro taller' + (t.hayAG ? ' (aprox.)' : '');
    var calculando = cotizando ? ' <span style="color:var(--muted)">·  calculando…</span>' : '';
    // Si el carrito trae refacciones del mayorista, se dice ANTES de cobrar: no salen
    // del taller sino del proveedor, y eso cambia el tiempo de entrega.
    var hayAG = Object.keys(carrito.lineas).some(function (sku) {
      return porSku[sku] && porSku[sku].origen === 'ag' && porSku[sku].sale_de !== 'taller';
    });
    var hayTaller = Object.keys(carrito.lineas).some(function (sku) {
      return porSku[sku] && porSku[sku].sale_de === 'taller';
    });
    dialogo.querySelector('[data-checkout-resumen]').innerHTML =
      '<div><span>' + t.piezas + (t.piezas === 1 ? ' pieza' : ' piezas') + '</span><span>' + precio(t.centavos) + '</span></div>' +
      (t.hayPropio || t.hayAG
        ? '<div><span>' + esc(pendiente ? 'Envío' : etiqueta) + '</span><span>' +
          (pendiente ? 'Se calcula con tu dirección' : ePropio === 0 ? 'Gratis' : precio(ePropio)) +
          (t.hayAG ? '' : calculando) + '</span></div>' : '') +
      (t.hayAG || eAG > 0
        ? '<div><span>' + esc(etiquetaAG) + '</span><span>' + precio(eAG) + (t.hayAG ? calculando : '') + '</span></div>' : '') +
      '<div class="checkout__total"><span>Total</span><span>' +
        precio(t.centavos + (pendiente ? eAG : e)) + (pendiente ? ' + envío' : '') + '</span></div>' +
      (hayAG
        ? '<div style="display:block;font-size:.86rem;color:var(--muted);margin-top:8px">' +
          'Algunas refacciones de tu carrito las surte nuestro proveedor: llegan primero a nuestro ' +
          'taller y de aquí te las mandamos, así que pueden tardar unos días más. Si algo no ' +
          'estuviera disponible, te avisamos y te devolvemos tu dinero.</div>'
        : hayTaller
          ? '<div style="display:block;font-size:.86rem;color:var(--muted);margin-top:8px">' +
            'Algunas refacciones de tu carrito salen de nuestro taller en 2 a 4 días hábiles. ' +
            'Si algo no estuviera disponible, te avisamos y te devolvemos tu dinero.</div>'
          : '');
  }

  function cpActual() {
    return cpEl ? (cpEl.value || '').trim() : '';
  }

  /* Le pide al worker el precio real del envío a esta dirección. Nunca es
     obligatorio: si falla, si tarda o si el worker no cotiza, el resumen se
     queda con la tarifa plana y el cliente paga eso. El número que se cobra
     lo vuelve a calcular el worker en /pedido — esto es solo para enseñarlo. */
  // Las piezas del mayorista se cotizan con el puro CP (el mayorista cobra por CP): se pide
  // en cuanto el cliente lo teclea, y la cotización del mayorista (tarda unos
  // segundos) ya está lista cuando termina la dirección.
  function pedirCotizacion() {
    var porAG = totalCarrito().hayAG && !!(envioCfg && envioCfg.ag);
    var porPaqueteria = !!(envioCfg && envioCfg.cotizado) || envioPorCotizar(totalCarrito());
    if (!porAG && !porPaqueteria) return;
    var cp = cpActual();
    if (!/^[0-9]{5}$/.test(cp)) return;
    var d = {
      calle: valor('calle'), colonia: valor('colonia'), cp: cp,
      ciudad: valor('ciudad'), estado: valor('estado'), referencias: valor('referencias')
    };
    var completa = !!(d.calle && d.colonia && d.ciudad && d.estado);
    if (!completa && !porAG) return;
    var lineas = Object.keys(carrito.lineas).map(function (sku) {
      return { sku: sku, cantidad: carrito.lineas[sku] };
    });
    if (!lineas.length) return;

    var turno = ++cotTurno;
    cotizando = true;
    pintarResumen();
    fetch(API + '/cotizar-envio', {
      method: 'POST',
      signal: limite(T_ENVIAR),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lineas: lineas, envio: d })
    })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (q) {
        if (turno !== cotTurno) return;     // ya se pidió otra
        cotizando = false;
        if (q && typeof q.envio_centavos === 'number') {
          var desglose = typeof q.envio_propio_centavos === 'number';
          cotizacion = {
            cp: cp, centavos: q.envio_centavos,
            propio: desglose ? q.envio_propio_centavos : q.envio_centavos,
            ag: desglose ? (q.envio_ag ? q.envio_ag.centavos : 0) + (q.envio_taller_centavos || 0) : 0,
            agPaq: q.envio_ag ? q.envio_ag.paqueteria : null,
            completa: desglose ? !!q.direccion_completa : true,
            paqueteria: q.modo === 'cotizado' ? q.paqueteria : null,
            dias: q.modo === 'cotizado' ? q.dias : null
          };
        }
        pintarResumen();
      })
      .catch(function () { if (turno !== cotTurno) return; cotizando = false; pintarResumen(); });
  }

  function valor(campo) {
    return formulario && formulario.elements[campo] ? (formulario.elements[campo].value || '').trim() : '';
  }

  function cerrarCheckout() {
    if (dialogo.close) dialogo.close();
    else dialogo.removeAttribute('open');
  }


  // Lo que el snippet del <head> guardó del primer toque (referrer, utm_*,
  // página de aterrizaje). Si no hay nada, no se manda nada.
  function origenWeb() {
    try { return JSON.parse(localStorage.getItem('emisha-origen-v1')) || undefined; } catch (e) { return undefined; }
  }

  function prellenar() {
    try {
      var d = JSON.parse(localStorage.getItem(DATOS));
      if (!d) return;
      CAMPOS.forEach(function (k) {
        var campo = formulario.elements[k];
        if (campo && !campo.value && d[k]) campo.value = d[k];
      });
    } catch (e) { /* datos corruptos: el formulario queda vacío */ }
  }

  function leerFormulario() {
    var d = {};
    CAMPOS.forEach(function (k) {
      d[k] = (formulario.elements[k] ? formulario.elements[k].value : '').trim();
    });
    try { localStorage.setItem(DATOS, JSON.stringify(d)); } catch (e) {}
    // «¿Cómo nos encontraste?» se manda pero NO se recuerda: la segunda compra
    // no nos la trajo Google otra vez, y prellenar la respuesta vieja la sesga.
    d.referencia = formulario.elements.referencia ? formulario.elements.referencia.value : '';
    d.referencia_detalle = formulario.elements.referencia_detalle ? formulario.elements.referencia_detalle.value.trim() : '';
    d.acepta_marketing = !!(formulario.elements.acepta_marketing && formulario.elements.acepta_marketing.checked);
    return d;
  }

  function pagar(datos) {
    var lineas = Object.keys(carrito.lineas).map(function (sku) {
      return { sku: sku, cantidad: carrito.lineas[sku] };
    });
    if (!lineas.length) return;
    // El mismo tope que /pedido en el worker: avisar aquí y no después del clic.
    if (lineas.length > 100) {
      cerrarCheckout();
      avisar('Un pedido admite hasta 100 productos distintos. Divide tu carrito en dos pedidos ' +
        'o escríbenos por WhatsApp al +52 55 7563 9255.', true);
      return;
    }

    var confirmar = dialogo.querySelector('[data-confirmar]');
    confirmar.disabled = true;
    confirmar.textContent = 'Preparando el pago…';

    fetch(API + '/pedido', {
      method: 'POST',
      signal: limite(T_ENVIAR),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        carrito_id: carrito.carrito_id,
        lineas: lineas,
        comprador: { nombre: datos.nombre, email: datos.email, telefono: datos.telefono,
                     referencia: datos.referencia, referencia_detalle: datos.referencia_detalle,
                     acepta_marketing: datos.acepta_marketing },
        origen_web: origenWeb(),
        envio: {
          calle: datos.calle, colonia: datos.colonia, cp: datos.cp,
          ciudad: datos.ciudad, estado: datos.estado, referencias: datos.referencias
        }
      })
    })
      .then(function (r) { return r.json().then(function (d) { return { status: r.status, datos: d }; }); })
      .then(function (r) {
        if ((r.status === 201 || r.status === 200) && r.datos.url_pago) {
          if (!URL_MP.test(String(r.datos.url_pago))) {
            // Solo se sale hacia Mercado Pago. Otra URL no se sigue.
            restaurarBoton();
            cerrarCheckout();
            avisar('No se pudo abrir Mercado Pago. Inténtalo de nuevo en un momento o ' +
              'escríbenos por WhatsApp al +52 55 7563 9255 y te mandamos el link de pago.', true);
            return;
          }
          // Recordar el folio para la página de gracias (MP a veces regresa
          // sin query params si el cliente cierra a medias).
          try { localStorage.setItem('emisha-ultimo-pedido', r.datos.pedido_id); } catch (e) {}
          window.location.href = r.datos.url_pago;
          return;
        }
        if (r.status === 409 && r.datos.faltantes) {
          // No alcanzó el stock: ajustar el carrito a lo que sí hay.
          restaurarBoton();
          cerrarCheckout();
          r.datos.faltantes.forEach(function (f) {
            if (porSku[f.sku]) porSku[f.sku].stock = f.available;
            fijarCantidad(f.sku, Math.min(carrito.lineas[f.sku] || 0, f.available));
          });
          avisar('El inventario cambió mientras armabas tu carrito: lo ajustamos a las ' +
            'piezas que sí hay. Revisa las cantidades y vuelve a intentar.', true);
          return;
        }
        restaurarBoton();
        cerrarCheckout();
        if (r.status === 503) {
          // Pago en línea aún no habilitado (falta el token de MP en el worker).
          avisar('El pago en línea se activa muy pronto. Mientras tanto escríbenos por ' +
            'WhatsApp al +52 55 7563 9255 con lo que traes en el carrito y te lo apartamos.', true);
        } else {
          avisar((r.datos && r.datos.error) || 'No se pudo iniciar el pago. Inténtalo de nuevo.', true);
        }
      })
      .catch(function (e) {
        restaurarBoton();
        cerrarCheckout();
        avisar(e && e.name === 'TimeoutError'
          ? 'Mercado Pago está tardando en responder. Inténtalo de nuevo en un momento o ' +
            'escríbenos por WhatsApp al +52 55 7563 9255.'
          : 'No se pudo iniciar el pago. Revisa tu conexión e inténtalo de nuevo.', true);
      });
  }

  /* --- Autocompletado por código postal ---------------------------------- */
  /* SEPOMEX: un CP cae en UN municipio y UN estado, pero en varias colonias
     (una sola en un tercio de los casos, seis o más en la cuarta parte). Por
     eso la colonia es un input cuando hay una y un select cuando hay varias,
     siempre con salida a "Otra" por si la colonia no está en el catálogo. */

  var cpEl = formulario && formulario.elements.cp;
  var coloniaEl = formulario && formulario.elements.colonia;
  var coloniaSel = dialogo && dialogo.querySelector('[data-colonia-sel]');
  var cpAviso = dialogo && dialogo.querySelector('[data-cp-aviso]');
  var cpUltimo = '';
  var autollenado = false;   // ¿ciudad/estado los pusimos nosotros?

  function decirCp(texto) {
    if (!cpAviso) return;
    cpAviso.textContent = texto || '';
    cpAviso.hidden = !texto;
  }

  // El "required" viaja con el control visible: un campo obligatorio oculto
  // no se puede enfocar y Chrome se niega a enviar el formulario sin decir nada.
  function mostrarInputColonia(valor) {
    if (coloniaSel) { coloniaSel.hidden = true; coloniaSel.required = false; }
    coloniaEl.hidden = false;
    coloniaEl.required = true;
    if (valor !== undefined) coloniaEl.value = valor;
  }

  function mostrarSelectColonia(colonias) {
    if (!coloniaSel) return mostrarInputColonia();
    coloniaSel.textContent = '';
    var vacia = document.createElement('option');
    vacia.value = '';
    vacia.textContent = 'Elige tu colonia…';
    coloniaSel.appendChild(vacia);
    colonias.forEach(function (c) {
      var o = document.createElement('option');
      o.value = c;
      o.textContent = c;
      coloniaSel.appendChild(o);
    });
    var otra = document.createElement('option');
    otra.value = '__otra__';
    otra.textContent = 'Otra (escribirla)';
    coloniaSel.appendChild(otra);

    // Si ya traía una colonia (datos guardados) y está en la lista, se respeta.
    if (coloniaEl.value && colonias.indexOf(coloniaEl.value) !== -1) {
      coloniaSel.value = coloniaEl.value;
    } else {
      coloniaSel.value = '';
      coloniaEl.value = '';
    }
    coloniaSel.hidden = false;
    coloniaSel.required = true;
    coloniaEl.hidden = true;
    coloniaEl.required = false;
  }

  if (coloniaSel) {
    coloniaSel.addEventListener('change', function () {
      if (coloniaSel.value === '__otra__') {
        mostrarInputColonia('');
        coloniaEl.focus();
        return;
      }
      coloniaEl.value = coloniaSel.value;   // el input sigue siendo el que se envía
      pedirCotizacion();
    });
  }

  function buscarCp() {
    if (!cpEl) return;
    var codigo = (cpEl.value || '').trim();
    if (!/^[0-9]{5}$/.test(codigo)) { decirCp(''); return; }
    if (codigo === cpUltimo) return;        // no repetir la consulta al salir del campo
    cpUltimo = codigo;
    decirCp('Buscando…');

    fetch(API + '/cp?codigo=' + codigo, { signal: limite(T_LEER) })
      .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, datos: d }; }); })
      .then(function (r) {
        if (!r.ok) {
          // 404: el CP no está en el catálogo. Se borra lo que habíamos puesto
          // nosotros — si no, queda la ciudad del CP anterior y el paquete se
          // va a otro lado sin que nadie lo note. Lo que escribió el cliente
          // a mano no se toca.
          if (autollenado) {
            formulario.elements.ciudad.value = '';
            formulario.elements.estado.value = '';
            autollenado = false;
          }
          mostrarInputColonia();
          decirCp('No encontramos ese código postal. Escribe los datos a mano.');
          return;
        }
        formulario.elements.ciudad.value = r.datos.municipio;
        formulario.elements.estado.value = r.datos.estado;
        autollenado = true;
        pedirCotizacion();   // ya hay destino: el envío real se puede cotizar
        var colonias = r.datos.colonias || [];
        if (colonias.length === 1) {
          mostrarInputColonia(colonias[0]);
          decirCp(r.datos.municipio + ', ' + r.datos.estado);
        } else if (colonias.length > 1) {
          mostrarSelectColonia(colonias);
          decirCp(r.datos.municipio + ', ' + r.datos.estado + ' · elige tu colonia');
        } else {
          mostrarInputColonia();
          decirCp(r.datos.municipio + ', ' + r.datos.estado);
        }
      })
      .catch(function () {
        cpUltimo = '';                      // que se pueda reintentar
        mostrarInputColonia();
        decirCp('No pudimos consultar el código postal. Escribe los datos a mano.');
      });
  }

  if (cpEl) {
    cpEl.addEventListener('input', function () {
      if (/^[0-9]{5}$/.test(cpEl.value.trim())) buscarCp();
    });
    cpEl.addEventListener('blur', buscarCp);
  }

  // La calle y la colonia no cambian el precio del envío (la paquetería cobra
  // por CP y por bulto), pero sí completan la dirección: hasta que están, no
  // hay nada que cotizar. Por eso se reintenta al salir de cada campo.
  ['calle', 'colonia'].forEach(function (campo) {
    var el = formulario && formulario.elements[campo];
    if (el) el.addEventListener('blur', function () {
      // Lo del mayorista ya se cotizó con el CP; lo propio por paquetería necesita
      // la dirección entera, así que se vuelve a pedir al completarla.
      if (!cotizacion || (!cotizacion.completa &&
          ((envioCfg && envioCfg.cotizado) || envioPorCotizar(totalCarrito())))) pedirCotizacion();
    });
  });

  function restaurarBoton() {
    var confirmar = dialogo.querySelector('[data-confirmar]');
    confirmar.disabled = false;
    confirmar.textContent = 'Continuar al pago';
  }

  cargarCatalogo();
})();
