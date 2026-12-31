/* ==========================================================================
   Emisha — cotizador de impresión 3D
   Lee archivos STL y 3MF en el navegador, calcula el volumen real de la malla
   y estima el precio. Los archivos NUNCA se suben a ningún servidor.

   Si la pieza (o el tamaño final que pida el cliente) no cabe en la cama,
   el cotizador la corta solo, en una cuadrícula de secciones imprimibles,
   las enseña separadas en el visor 3D y suma el ensamble al estimado.
   ========================================================================== */
(function () {
  'use strict';

  /* ======================================================================
     CONFIGURACIÓN DE PRECIOS — ajustar aquí y en ningún otro lado.
     Los valores de abajo son un punto de partida, no precios definitivos.
     ====================================================================== */
  var CONFIG = {
    materiales: {
      pla:  { nombre: 'PLA',  densidad: 1.24, precioKg: 300 },
      petg: { nombre: 'PETG', densidad: 1.27, precioKg: 300 },
      tpu:  { nombre: 'TPU',  densidad: 1.21, precioKg: 450 }
    },
    /* Material realmente depositado = cascarón + relleno. Cuando se conoce
       el área superficial de la malla, el cascarón se calcula de verdad
       (área × paredMm): una pieza chica y delgada es casi pura pared y una
       grande es casi puro relleno. fraccionSolida queda de respaldo para
       cuando solo hay volumen. */
    paredMm: 1.2,              // espesor efectivo: perímetros + tapas
    fraccionSolida: function (relleno) { return 0.25 + 0.75 * relleno; },
    /* Imprimir con varios colores purga material en cada cambio (torre y
       flush del AMS): fracción extra de material por cada color adicional. */
    purgaPorColor: 0.08,
    velocidadCm3PorHora: 12,   // ritmo típico con boquilla de 0.4 mm
    tarifaHora: 75,            // MXN por hora de máquina (2026-12-01: $75/h + material, sin margen ni cargos fijos)
    margen: 1,                  // sobre material + máquina
    preparacionPorArchivo: 0,   // MXN, una sola vez por modelo: revisarlo y prepararlo
    alistadoPorCama: 0,         // MXN, por cada cama que hay que montar y desmontar
    ensamblePorPieza: 25,       // MXN, por cada sección extra al cortar: pegar y acabar la unión
    minimoPorPieza: 80,         // MXN, cobro mínimo por archivo (no por cada copia)
    camaMm: 256,                // Bambu Lab A1 / P1S / X1: 256 mm por lado
    alturaMm: 256,              // altura útil
    separacionMm: 6,            // hueco entre piezas al acomodarlas en la cama
    margenCorteMm: 4,           // holgura al cortar: ninguna sección llega al borde de la cama
    tamanoMaxMm: 5000,          // tope del tamaño final: figuras armadas de hasta 5 m
    /* Formato grande: lo que no cabe en la Bambu va a la Elegoo OrangeStorm
       Giga (cama 810 × 810 × 1010 mm) y, si ni ahí cabe, se corta en
       secciones de ese tamaño y se arma. Máquina ~$3 MXN/min de costo; el
       margen se suma igual que en todo lo demás. Ritmo con boquilla de
       0.6 mm: un laminado real dio ~61 cm³/h, se usa 50 para no quedarnos
       cortos con figuras de mucho detalle. */
    grande: {
      camaMm: 800,
      alturaMm: 1000,
      tarifaHora: 180,
      velocidadCm3PorHora: 50
    }
  };

  /* La impresora con la que se cotiza: la normal (Bambu) o la de formato
     grande. Se lee de CONFIG cada vez para que un ajuste en vivo cuente. */
  function maquina(grande) {
    var g = grande ? CONFIG.grande : CONFIG;
    return { grande: !!grande, camaMm: g.camaMm, alturaMm: g.alturaMm,
             tarifaHora: g.tarifaHora, velocidadCm3PorHora: g.velocidadCm3PorHora };
  }

  // Número de WhatsApp en formato internacional, sin + ni espacios.
  var WHATSAPP = '525575639255';

  // Worker de checkout: solo se le habla al pagar (POST /impresion) y para
  // la tarifa de envío y los códigos postales del formulario.
  var API = (/^(localhost|127\.0\.0\.1)$/.test(location.hostname))
    ? 'http://localhost:8787'
    : 'https://emisha-checkout.matosic-hrvoje.workers.dev';

  /* Tope de espera para hablar con el worker: sin él, una red que se cuelga
     deja el botón en «Subiendo…» para siempre. Navegadores sin
     AbortSignal.timeout (Safari < 16) siguen como antes, sin tope. */
  var ESPERA_JSON_MS = 30000, ESPERA_SUBIDA_MS = 180000;
  function conTope(ms) {
    return (typeof AbortSignal !== 'undefined' && AbortSignal.timeout)
      ? { signal: AbortSignal.timeout(ms) } : {};
  }
  function opciones(ms, extra) {
    var o = conTope(ms), k;
    for (k in extra) if (Object.prototype.hasOwnProperty.call(extra, k)) o[k] = extra[k];
    return o;
  }

  var $  = function (s, r) { return (r || document).querySelector(s); };
  var fmt = function (n) {
    return '$' + Math.round(n).toLocaleString('es-MX') + ' MXN';
  };
  var fmtPeso = function (g) {
    return g >= 1000 ? (g / 1000).toFixed(g >= 10000 ? 0 : 1) + ' kg'
                     : g.toFixed(0) + ' g';
  };

  /* ============================================================== STL === */
  function parseSTL(buffer) {
    var dv = new DataView(buffer);
    if (buffer.byteLength >= 84) {
      var n = dv.getUint32(80, true);
      var esperado = 84 + n * 50, sobra = buffer.byteLength - esperado;
      /* Binario si los triángulos caben en el archivo y: lo que sobra al final
         es poco (hay exportadores que dejan basura o relleno de unos bytes), o
         el encabezado no empieza con "solid" (un ASCII siempre empieza así).
         Un ASCII leído como binario da un conteo enorme que no cabe.        */
      if (n > 0 && sobra >= 0) {
        var cabeza = new TextDecoder().decode(new Uint8Array(buffer, 0, 5)).toLowerCase();
        if (sobra <= 4096 || cabeza !== 'solid') return parseBinarySTL(dv, n);
      }
    }
    return parseAsciiSTL(new TextDecoder().decode(buffer));
  }

  function parseBinarySTL(dv, n) {
    var tri = new Float32Array(n * 9), o = 84, k = 0;
    for (var i = 0; i < n; i++) {
      o += 12;                                   // la normal no se usa
      for (var j = 0; j < 9; j++) { tri[k++] = dv.getFloat32(o, true); o += 4; }
      o += 2;                                    // atributo
    }
    return tri;
  }

  function parseAsciiSTL(text) {
    var re = /vertex\s+(-?[\d.eE+-]+)\s+(-?[\d.eE+-]+)\s+(-?[\d.eE+-]+)/g;
    var out = [], m;
    while ((m = re.exec(text))) out.push(+m[1], +m[2], +m[3]);
    if (out.length < 9) throw new Error('El archivo STL no contiene triángulos legibles.');
    return new Float32Array(out);
  }

  /* ============================================================== ZIP === */
  /* 3MF es un ZIP. Se localiza 3D/3dmodel.model y se descomprime con la
     API DecompressionStream del navegador — sin librerías externas.        */
  function readZipEntries(buffer) {
    var dv = new DataView(buffer), len = buffer.byteLength;
    var eocd = -1, max = Math.min(len - 22, 65557);
    for (var i = len - 22; i >= len - 22 - max && i >= 0; i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('El archivo 3MF está dañado (no es un ZIP válido).');

    var count = dv.getUint16(eocd + 10, true);
    var off   = dv.getUint32(eocd + 16, true);
    var dec = new TextDecoder(), entries = [];
    for (var e = 0; e < count; e++) {
      if (dv.getUint32(off, true) !== 0x02014b50) break;
      var fnLen = dv.getUint16(off + 28, true);
      var exLen = dv.getUint16(off + 30, true);
      var cmLen = dv.getUint16(off + 32, true);
      entries.push({
        name:   dec.decode(new Uint8Array(buffer, off + 46, fnLen)),
        method: dv.getUint16(off + 10, true),
        cSize:  dv.getUint32(off + 20, true),
        local:  dv.getUint32(off + 42, true)
      });
      off += 46 + fnLen + exLen + cmLen;
    }
    return entries;
  }

  async function inflateEntry(buffer, entry) {
    var dv = new DataView(buffer);
    if (dv.getUint32(entry.local, true) !== 0x04034b50) {
      throw new Error('El archivo 3MF tiene una entrada corrupta.');
    }
    var fnLen = dv.getUint16(entry.local + 26, true);
    var exLen = dv.getUint16(entry.local + 28, true);
    var start = entry.local + 30 + fnLen + exLen;
    var raw   = new Uint8Array(buffer, start, entry.cSize);

    if (entry.method === 0) return new TextDecoder().decode(raw);
    if (entry.method !== 8) throw new Error('El 3MF usa una compresión no soportada.');
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('Este navegador no puede leer 3MF. Prueba con un archivo STL.');
    }
    var ds = new DecompressionStream('deflate-raw');
    var stream = new Blob([raw]).stream().pipeThrough(ds);
    /* Se cuentan los bytes mientras se descomprime: un ZIP de pocos MB puede
       inflarse a decenas de GB (bomba de compresión) y tumbar la pestaña sin
       aviso. Pasado el tope se corta y se explica.                        */
    var lector = stream.getReader(), texto = new TextDecoder(), partes = [], total = 0;
    for (;;) {
      var paso = await lector.read();
      if (paso.done) break;
      total += paso.value.byteLength;
      if (total > MAX_DESCOMPRIMIDO) {
        try { lector.cancel(); } catch (e) {}
        throw new Error('Este 3MF es demasiado grande para cotizarlo en el navegador. ' +
                        'Mándanoslo por WhatsApp y te lo cotizamos.');
      }
      partes.push(texto.decode(paso.value, { stream: true }));
    }
    partes.push(texto.decode());
    return partes.join('');
  }
  var MAX_DESCOMPRIMIDO = 300 * 1048576;   // 300 MB por entrada del 3MF

  /* ============================================================== 3MF === */
  var UNIDADES = { micron: 0.001, millimeter: 1, centimeter: 10,
                   inch: 25.4, foot: 304.8, meter: 1000 };

  /* --- matrices de 3MF -------------------------------------------------
     El atributo transform trae 12 números en orden fila-mayor: las tres
     primeras filas son la rotación/escala y la última la traslación.     */
  var IDENTIDAD = [1,0,0, 0,1,0, 0,0,1, 0,0,0];

  function leerMatriz(s) {
    if (!s) return IDENTIDAD.slice();
    var v = s.trim().split(/\s+/).map(Number);
    return (v.length === 12 && v.every(function (n) { return isFinite(n); }))
      ? v : IDENTIDAD.slice();
  }

  // Componer: aplicar "a" y después "b".
  function componer(a, b) {
    var r = new Array(12), i, j;
    for (i = 0; i < 3; i++)
      for (j = 0; j < 3; j++)
        r[i * 3 + j] = a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j];
    for (j = 0; j < 3; j++)
      r[9 + j] = a[9] * b[j] + a[10] * b[3 + j] + a[11] * b[6 + j] + b[9 + j];
    return r;
  }

  var NS_PRODUCCION = 'http://schemas.microsoft.com/3dmanufacturing/production/2015/06';

  /* Pintura multicolor por triángulo (atributo paint_color de Bambu/Orca,
     mmu_segmentation en Prusa). El código es un flujo de bits guardado en
     nibbles que se leen desde el FINAL de la cadena: 2 bits de "¿dividido?"
     (0 = triángulo uniforme) y 2 bits de estado; el estado 3 significa que
     el número real viene en el siguiente nibble (estado = 3 + ese valor).
     Estado k = pintado con el filamento k; 0 = sin pintar. Un triángulo
     subdividido (pintado a medias) codifica un árbol largo: se devuelve -1
     y conserva el color base — es solo la costura del pintado.            */
  function estadoDePintura(s) {
    if (!s) return 0;
    var nib = parseInt(s.charAt(s.length - 1), 16);
    if (!isFinite(nib) || (nib & 3) !== 0) return -1;   // raíz dividida
    var estado = (nib >> 2) & 3;
    if (estado < 3) return s.length === 1 ? estado : -1;
    if (s.length !== 2) return -1;
    var ext = parseInt(s.charAt(0), 16);
    return isFinite(ext) ? 3 + ext : -1;
  }

  function rutaDeComponente(comp) {
    return comp.getAttributeNS(NS_PRODUCCION, 'path') || comp.getAttribute('p:path') || '';
  }

  /* Creality Print escribe atributos con el prefijo p: (p:path, p:UUID) pero
     nunca declara xmlns:p. Para un parser de XML eso es un error fatal y el
     modelo entero se pierde. Se inyecta la declaración que falta y se vuelve
     a intentar; si el XML estaba mal por otra razón, se devuelve null.      */
  function repararPrefijoP(xml) {
    if (/xmlns:p\s*=/.test(xml)) return null;     // ya está declarado
    if (!/\sp:[A-Za-z_]/.test(xml)) return null;  // no usa el prefijo
    var m = /<model\b/.exec(xml);
    if (!m) return null;
    var corte = m.index + m[0].length;
    return xml.slice(0, corte) + ' xmlns:p="' + NS_PRODUCCION + '"' + xml.slice(corte);
  }

  /* Bambu Studio y PrusaSlicer usan la extensión "production" de 3MF: el
     archivo 3D/3dmodel.model no trae ni un solo vértice, solo <component>
     que apuntan a 3D/Objects/object_N.model dentro del mismo ZIP. Hay que
     seguir esas referencias y componer las transformaciones; si no, el
     modelo se ve vacío. Un mismo objeto puede aparecer varias veces con
     distinta transformación y cada copia cuenta.                          */
  async function parse3MF(buffer) {
    var entries = readZipEntries(buffer);

    function normalizar(p) { return String(p || '').replace(/^\/+/, '').toLowerCase(); }

    var raiz = entries.filter(function (e) { return /3dmodel\.model$/i.test(e.name); })[0]
            || entries.filter(function (e) { return /\.model$/i.test(e.name); })[0];
    if (!raiz) throw new Error('El 3MF no contiene un modelo 3D.');

    var cache = {};
    var mallaCache = {};        // ruta#objectid -> malla sin transformar
    var triangulosVistos = 0;
    /* Tope de seguridad. Cada triángulo retenido cuesta 72 bytes, así que
       12 millones son ~865 MB: pesado pero sobrevivible. El archivo legítimo
       más grande que hemos medido trae 6.9 millones, o sea que queda margen.
       Sin este tope, un proyecto que repite la misma malla 200 veces pide
       decenas de GB y la pestaña muere en silencio, sin ningún aviso.        */
    var MAX_TRIANGULOS = 12000000;

    async function cargar(ruta) {
      var clave = normalizar(ruta);
      if (cache[clave]) return cache[clave];
      var e = entries.filter(function (x) { return normalizar(x.name) === clave; })[0];
      if (!e) return (cache[clave] = null);
      var xml = await inflateEntry(buffer, e);
      var doc = new DOMParser().parseFromString(xml, 'application/xml');
      if (doc.querySelector('parsererror')) {
        var arreglado = repararPrefijoP(xml);
        if (arreglado) doc = new DOMParser().parseFromString(arreglado, 'application/xml');
      }
      if (doc.querySelector('parsererror')) return (cache[clave] = null);
      var objs = {};
      Array.prototype.forEach.call(doc.getElementsByTagName('object'), function (o) {
        objs[o.getAttribute('id')] = o;
      });
      return (cache[clave] = {
        doc: doc,
        objs: objs,
        escala: UNIDADES[(doc.documentElement.getAttribute('unit') || 'millimeter').toLowerCase()] || 1
      });
    }

    var trozos = [];

    async function acumular(ruta, objectId, mat, profundidad) {
      if (profundidad > 12) return;              // corta referencias circulares
      var mod = await cargar(ruta);
      if (!mod) return;
      var obj = mod.objs[objectId];
      if (!obj) return;
      var esc = mod.escala;

      var mesh = obj.getElementsByTagName('mesh')[0];
      if (mesh) {
        /* La malla se lee del DOM UNA sola vez por objeto y se guarda sin
           transformar. Un proyecto puede referenciar el mismo objeto cientos
           de veces; volver a recorrer el DOM en cada copia costaba segundos
           por instancia y llenaba la memoria hasta tumbar la pestaña.        */
        var clave = normalizar(ruta) + '#' + objectId;
        var base = mallaCache[clave];
        if (base === undefined) {
          base = null;
          var vs = mesh.getElementsByTagName('vertex');
          var ts = mesh.getElementsByTagName('triangle');
          if (vs.length && ts.length) {
            var verts = new Float64Array(vs.length * 3), i;
            for (i = 0; i < vs.length; i++) {
              verts[i * 3]     = parseFloat(vs[i].getAttribute('x')) * esc;
              verts[i * 3 + 1] = parseFloat(vs[i].getAttribute('y')) * esc;
              verts[i * 3 + 2] = parseFloat(vs[i].getAttribute('z')) * esc;
            }
            var triBase = new Float64Array(ts.length * 9);
            var pintura = null;
            var k = 0;
            for (var t = 0; t < ts.length; t++) {
              var idx = [ts[t].getAttribute('v1'), ts[t].getAttribute('v2'), ts[t].getAttribute('v3')];
              for (var n = 0; n < 3; n++) {
                var b = (+idx[n]) * 3;
                triBase[k++] = verts[b]; triBase[k++] = verts[b + 1]; triBase[k++] = verts[b + 2];
              }
              var pc = ts[t].getAttribute('paint_color') ||
                       ts[t].getAttribute('slic3r:mmu_segmentation');
              if (pc) {
                if (!pintura) pintura = new Int16Array(ts.length);
                pintura[t] = estadoDePintura(pc);
              }
            }
            base = { tri: triBase, pintura: pintura };
          }
          mallaCache[clave] = base;
        }

        if (base) {
          triangulosVistos += base.tri.length / 9;
          if (triangulosVistos > MAX_TRIANGULOS) {
            throw new Error('El modelo es demasiado pesado para medirlo en el navegador. '
                          + 'Mándanoslo por WhatsApp y lo cotizamos nosotros.');
          }
          var tri = new Float64Array(base.tri.length);
          for (var v = 0; v < base.tri.length; v += 3) {
            var x = base.tri[v], y = base.tri[v + 1], z = base.tri[v + 2];
            tri[v]     = x * mat[0] + y * mat[3] + z * mat[6] + mat[9];
            tri[v + 1] = x * mat[1] + y * mat[4] + z * mat[7] + mat[10];
            tri[v + 2] = x * mat[2] + y * mat[5] + z * mat[8] + mat[11];
          }
          /* Se recuerda de qué objeto salió cada trozo: en Bambu las partes
             de un objeto multicolor son sub-objetos con su propio extrusor,
             y ese id es el que después decide el color de este trozo. La
             pintura por triángulo (si la hay) viaja junto y es compartida
             entre todas las instancias del mismo objeto. */
          trozos.push({ tri: tri, idMalla: objectId, pintura: base.pintura });
        }
      }

      var comps = obj.getElementsByTagName('component');
      for (var c = 0; c < comps.length; c++) {
        var destino = rutaDeComponente(comps[c]) || ruta;
        await acumular(destino,
                       comps[c].getAttribute('objectid'),
                       componer(leerMatriz(comps[c].getAttribute('transform')), mat),
                       profundidad + 1);
      }
    }

    var modRaiz = await cargar(raiz.name);
    if (!modRaiz) throw new Error('El modelo dentro del 3MF no se pudo leer.');

    /* <build> dice qué objetos se imprimen y con qué transformación. Se usa
       el documento que ya quedó en caché: volver a descomprimir y a parsear
       la raíz cuesta el doble y, si el XML necesitó reparación, la segunda
       lectura se quedaría sin ella.                                        */
    var items = modRaiz.doc.getElementsByTagName('item');

    /* Cada <item> del build es una pieza que se imprime por separado —en un
       proyecto de Bambu con varias placas, todas vienen aquí, desplazadas en
       X/Y. Las medimos una por una para poder mostrar el desglose y para
       saber cuántas caben en una cama.                                      */
    var partes = [];

    function cerrarParte(objectId) {
      if (!trozos.length) return;
      var v = 0, len = 0, z;
      for (z = 0; z < trozos.length; z++) {
        v += volumenDeMalla(trozos[z].tri);
        len += trozos[z].tri.length;
      }
      var m = new Float64Array(len), pos = 0, rangos = [];
      for (z = 0; z < trozos.length; z++) {
        var tz = trozos[z];
        if (!tz.pintura) {
          m.set(tz.tri, pos);
          rangos.push({ ini: pos, fin: pos + tz.tri.length,
                        idMalla: tz.idMalla, pintado: 0, color: null });
          pos += tz.tri.length;
          continue;
        }
        /* Malla pintada: los triángulos se reordenan agrupados por color
           para que cada grupo sea un tramo continuo del búfer y el visor
           lo pinte de un jalón. El volumen no depende del orden. */
        var grupos = {}, t, e;
        for (t = 0; t < tz.pintura.length; t++) {
          e = tz.pintura[t];
          (grupos[e] || (grupos[e] = [])).push(t);
        }
        for (e in grupos) {
          var lista = grupos[e], ini = pos;
          for (t = 0; t < lista.length; t++) {
            var o = lista[t] * 9;
            for (var c9 = 0; c9 < 9; c9++) m[pos + c9] = tz.tri[o + c9];
            pos += 9;
          }
          rangos.push({ ini: ini, fin: pos, idMalla: tz.idMalla,
                        pintado: +e > 0 ? +e : 0, color: null });
        }
      }
      /* La caja sale de la malla completa de la parte, no de la unión de
         las cajas de sus componentes: dos componentes separados miden lo
         que abarcan juntos, no lo que mide el mayor. Los límites absolutos
         se guardan para poder pintar la cama debajo de cada placa.        */
      var lim = limitesDeMalla(m);
      partes.push({
        volumenMm3: Math.abs(v),
        caja: [lim.max[0] - lim.min[0], lim.max[1] - lim.min[1], lim.max[2] - lim.min[2]],
        limites: lim, malla: m, rangos: rangos,
        objectId: objectId || null, color: null, placa: null
      });
      trozos = [];
    }

    for (var i = 0; i < items.length; i++) {
      await acumular(raiz.name,
                     items[i].getAttribute('objectid'),
                     leerMatriz(items[i].getAttribute('transform')),
                     0);
      cerrarParte(items[i].getAttribute('objectid'));
    }

    // Sin <build> utilizable, medimos todos los objetos de la raíz.
    if (!partes.length) {
      var ids = Object.keys(modRaiz.objs);
      for (var j = 0; j < ids.length; j++) {
        await acumular(raiz.name, ids[j], IDENTIDAD.slice(), 0);
        cerrarParte(ids[j]);
      }
    }

    var volumen = 0, caja = null, numTri = 0;
    for (var q = 0; q < partes.length; q++) {
      volumen += partes[q].volumenMm3;
      caja = unirCaja(caja, partes[q].caja);
      numTri += partes[q].malla.length;
    }

    if (!volumen) throw new Error('El 3MF no contiene geometría medible.');

    var bambu = await leerMetadatosBambu(buffer, entries, normalizar, partes);

    /* Una sola malla continua para el visor y para el corte automático. */
    var malla = new Float64Array(numTri), pos = 0;
    for (var m = 0; m < partes.length; m++) {
      malla.set(partes[m].malla, pos);
      pos += partes[m].malla.length;
    }

    return { volumenMm3: volumen, caja: caja, partes: partes, malla: malla,
             placas: bambu.placas, gramosSlicer: bambu.gramos,
             horasSlicer: bambu.horas };
  }

  /* Metadatos de Bambu Studio / Orca, si vienen. La paleta de filamentos
     está en Metadata/project_settings.config (JSON), en
     Metadata/model_settings.config (XML) van el extrusor de cada objeto y
     el reparto de objetos en placas (<plate> con plater_id y sus
     <model_instance>), y si el proyecto se guardó ya laminado,
     Metadata/slice_info.config trae por placa el peso real en gramos
     (weight) y el tiempo estimado en segundos (prediction) que calculó el
     propio laminador — el mejor dato posible, purga incluida. Todo es
     opcional: un STL o un 3MF genérico no lo traen, el visor pinta gris y
     material y camas se estiman por geometría. Nada de aquí puede tumbar
     la cotización. Devuelve {placas, gramos, horas} con ceros en lo que
     el archivo no traiga.                                               */
  function hexARgb(h) {
    var m = /^#?([0-9a-f]{6})/i.exec(String(h || ''));
    if (!m) return null;
    var n = parseInt(m[1], 16);
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  }

  async function leerMetadatosBambu(buffer, entries, normalizar, partes) {
    var res = { placas: 0, gramos: 0, horas: 0 };

    function entrada(nombre) {
      return entries.filter(function (x) { return normalizar(x.name) === nombre; })[0];
    }

    /* --- lo que ya midió el laminador -------------------------------- */
    try {
      var sli = entrada('metadata/slice_info.config');
      if (sli) {
        var docS = new DOMParser().parseFromString(
          await inflateEntry(buffer, sli), 'application/xml');
        if (!docS.querySelector('parsererror')) {
          var pls = docS.getElementsByTagName('plate');
          var g = 0, seg = 0;
          for (var sp = 0; sp < pls.length; sp++) {
            var mdsS = pls[sp].getElementsByTagName('metadata');
            for (var sy = 0; sy < mdsS.length; sy++) {
              var kS = mdsS[sy].getAttribute('key');
              var vS = parseFloat(mdsS[sy].getAttribute('value'));
              if (kS === 'weight' && isFinite(vS)) g += vS;
              else if (kS === 'prediction' && isFinite(vS)) seg += vS;
            }
          }
          if (g > 0) res.gramos = g;
          if (seg > 0) res.horas = seg / 3600;
          if (pls.length) res.placas = pls.length;
        }
      }
    } catch (e) { /* metadatos opcionales */ }

    try {
      var mset = entrada('metadata/model_settings.config');
      if (!mset) return res;

      var doc = new DOMParser().parseFromString(
        await inflateEntry(buffer, mset), 'application/xml');
      if (doc.querySelector('parsererror')) return res;

      var p, y;

      /* --- placas: qué objeto vive en qué placa ------------------------ */
      var placaDe = {};
      var nodosPlaca = doc.getElementsByTagName('plate');
      for (p = 0; p < nodosPlaca.length; p++) {
        var idPlaca = null;
        var mdsP = nodosPlaca[p].getElementsByTagName('metadata');
        for (y = 0; y < mdsP.length; y++) {
          if (mdsP[y].getAttribute('key') === 'plater_id') {
            idPlaca = mdsP[y].getAttribute('value'); break;
          }
        }
        if (idPlaca === null) idPlaca = String(p + 1);
        var inst = nodosPlaca[p].getElementsByTagName('model_instance');
        for (y = 0; y < inst.length; y++) {
          var mdsI = inst[y].getElementsByTagName('metadata');
          for (var w = 0; w < mdsI.length; w++) {
            if (mdsI[w].getAttribute('key') === 'object_id') {
              placaDe[mdsI[w].getAttribute('value')] = idPlaca;
            }
          }
        }
      }
      var vistas = {};
      for (p = 0; p < partes.length; p++) {
        partes[p].placa = placaDe[partes[p].objectId] || null;
        if (partes[p].placa !== null) vistas[partes[p].placa] = true;
      }
      if (Object.keys(vistas).length) res.placas = Object.keys(vistas).length;

      /* --- colores: extrusor por objeto + paleta del proyecto ---------- */
      var proj = entrada('metadata/project_settings.config');
      if (proj) {
        var conf = JSON.parse(await inflateEntry(buffer, proj));
        var colores = (conf.filament_colour || conf.filament_color || []).map(hexARgb);
        if (colores.length) {
          /* Extrusor por objeto Y por parte. En Bambu un objeto multicolor
             es un objeto con <part> hijas, cada una con su extrusor, y el
             id de la parte es el del sub-objeto que trae su malla — pero
             ese id es LOCAL al objeto (el mismo "1" se repite en cada
             objeto del proyecto), así que la clave buena es el par
             objeto/parte; el id suelto queda de respaldo para las
             versiones del formato que numeran las partes de corrido.     */
          var extrusorObj = {}, extrusorPar = {};
          Array.prototype.forEach.call(doc.getElementsByTagName('object'), function (o) {
            var id = o.getAttribute('id');
            var mds = o.getElementsByTagName('metadata');
            for (var k = 0; k < mds.length; k++) {
              if (mds[k].getAttribute('key') === 'extruder' && mds[k].parentNode === o) {
                extrusorObj[id] = +mds[k].getAttribute('value'); break;
              }
            }
            Array.prototype.forEach.call(o.getElementsByTagName('part'), function (pt) {
              var pid = pt.getAttribute('id');
              var valor = null;
              var mdp = pt.getElementsByTagName('metadata');
              for (var k2 = 0; k2 < mdp.length; k2++) {
                if (mdp[k2].getAttribute('key') === 'extruder' && mdp[k2].parentNode === pt) {
                  valor = +mdp[k2].getAttribute('value'); break;
                }
              }
              if (valor === null && (id in extrusorObj)) valor = extrusorObj[id];
              if (valor === null) return;
              extrusorPar[id + '/' + pid] = valor;
              /* El id suelto solo sirve si es inequívoco en todo el
                 proyecto: dos partes con el mismo id y distinto extrusor
                 lo anulan. Mejor sin color que con el color equivocado. */
              if (!(pid in extrusorPar)) extrusorPar[pid] = valor;
              else if (extrusorPar[pid] !== valor) extrusorPar[pid] = null;
            });
          });
          for (p = 0; p < partes.length; p++) {
            var oid = partes[p].objectId;
            var ex = extrusorObj[oid] || 1;
            partes[p].color = colores[ex - 1] || null;
            var rgs = partes[p].rangos || [];
            for (var rr = 0; rr < rgs.length; rr++) {
              /* La pintura por triángulo mana sobre el extrusor de la parte. */
              if (rgs[rr].pintado > 0) {
                rgs[rr].color = colores[rgs[rr].pintado - 1] || partes[p].color;
                continue;
              }
              var exR = extrusorPar[oid + '/' + rgs[rr].idMalla];
              if (exR === undefined) exR = extrusorPar[rgs[rr].idMalla];
              rgs[rr].color = (exR ? colores[exR - 1] : null) || partes[p].color;
            }
          }
        }
      }
    } catch (e) { /* metadatos opcionales */ }
    return res;
  }

  function escalaDeTransformacion(str) {
    if (!str) return 1;
    var m = str.trim().split(/\s+/).map(Number);
    if (m.length < 9 || m.some(isNaN)) return 1;
    var det = m[0] * (m[4] * m[8] - m[5] * m[7])
            - m[1] * (m[3] * m[8] - m[5] * m[6])
            + m[2] * (m[3] * m[7] - m[4] * m[6]);
    return Math.abs(det) || 1;
  }

  /* ============================================================== 3DM ===
     Rhino. Se lee con rhino3dm.js (MIT, de McNeel), que vive en vendor/ y se
     carga solo la primera vez que alguien suelta un .3dm (2.5 MB de wasm).
     rhino3dm NO malla superficies: usa las mallas de render que Rhino guarda
     en el archivo. Un archivo guardado con «Guardar pequeño» (o un Brep que
     nunca se vio sombreado) no las trae, y eso se dice en el error.
     Se respetan las unidades del modelo (un .3dm en metros sale en mm), se
     saltan capas y objetos ocultos y se expanden los bloques.              */
  var RHINO_BASE = '/assets/js/vendor/rhino3dm-8.35.0/';
  var rhinoListo = null;

  function cargarRhino() {
    if (rhinoListo) return rhinoListo;
    rhinoListo = new Promise(function (ok, mal) {
      if (window.rhino3dm) return ok();
      var s = document.createElement('script');
      s.src = RHINO_BASE + 'rhino3dm.min.js';
      s.onload = ok;
      s.onerror = function () { mal(new Error('No se pudo cargar el lector de Rhino. Revisa tu conexión.')); };
      document.head.appendChild(s);
    }).then(function () {
      return window.rhino3dm({ locateFile: function (f) { return RHINO_BASE + f; } });
    });
    rhinoListo.catch(function () { rhinoListo = null; });
    return rhinoListo;
  }

  function mmPorUnidad(rh, u) {
    var U = rh.UnitSystem, tabla = [
      [U.Millimeters, 1], [U.Centimeters, 10], [U.Meters, 1000],
      [U.Inches, 25.4], [U.Feet, 304.8], [U.Microns, 0.001],
      [U.Kilometers, 1e6], [U.Yards, 914.4], [U.Decimeters, 100]
    ];
    for (var i = 0; i < tabla.length; i++) if (tabla[i][0] === u) return tabla[i][1];
    return 1;   // sin unidades: se asume mm, como un STL
  }

  function multiplicar4(a, b) {   // 4×4 por renglones
    var r = new Array(16);
    for (var i = 0; i < 4; i++) for (var j = 0; j < 4; j++) {
      r[i * 4 + j] = a[i * 4] * b[j] + a[i * 4 + 1] * b[4 + j]
                   + a[i * 4 + 2] * b[8 + j] + a[i * 4 + 3] * b[12 + j];
    }
    return r;
  }

  async function parse3DM(buffer) {
    var rh = await cargarRhino();
    var doc = rh.File3dm.fromByteArray(new Uint8Array(buffer));
    if (!doc) throw new Error('El archivo 3DM está dañado o es de una versión que no se puede leer.');
    try {
      var k = mmPorUnidad(rh, doc.settings().modelUnitSystem);
      var escala = [k, 0, 0, 0, 0, k, 0, 0, 0, 0, k, 0, 0, 0, 0, 1];
      var capas = doc.layers(), objetos = doc.objects(), defs = doc.instanceDefinitions();
      var capaVisible = [], porId = {}, i;
      for (i = 0; i < capas.count; i++) capaVisible[capas.get(i).index] = capas.get(i).visible;
      for (i = 0; i < objetos.count; i++) porId[objetos.get(i).attributes().id] = i;
      var trozos = [], total = 0, sinMalla = 0;

      function mallasDe(g) {
        if (g instanceof rh.Mesh) return [g];
        if (g instanceof rh.Extrusion) { var m = g.getMesh(rh.MeshType.Any); return m ? [m] : []; }
        if (g instanceof rh.Brep) {
          var caras = g.faces(), out = [];
          for (var c = 0; c < caras.count; c++) {
            var mc = caras.get(c).getMesh(rh.MeshType.Any);
            if (mc) out.push(mc);
          }
          return out;
        }
        return null;   // curvas, textos, puntos: no son sólidos
      }

      function emitir(m, xf) {
        var j = m.toThreejsJSON(), pos = j.data.attributes.position.array;
        var idx = j.data.index ? j.data.index.array : null;
        var n = idx ? idx.length : pos.length / 3, t = new Float32Array(n * 3);
        for (var q = 0; q < n; q++) {
          var v = (idx ? idx[q] : q) * 3, x = pos[v], y = pos[v + 1], z = pos[v + 2];
          t[q * 3]     = xf[0] * x + xf[1] * y + xf[2]  * z + xf[3];
          t[q * 3 + 1] = xf[4] * x + xf[5] * y + xf[6]  * z + xf[7];
          t[q * 3 + 2] = xf[8] * x + xf[9] * y + xf[10] * z + xf[11];
        }
        trozos.push(t); total += t.length;
      }

      function procesar(obj, xf, nivel) {
        var at = obj.attributes();
        if (!at.visible || capaVisible[at.layerIndex] === false) return;
        var g = obj.geometry();
        if (g instanceof rh.InstanceReference) {
          if (nivel > 8) return;
          var xr = multiplicar4(xf, g.xform.toFloatArray(true));
          for (var d = 0; d < defs.count; d++) {
            var def = defs.get(d);
            if (def.id !== g.parentIdefId) continue;
            var ids = def.getObjectIds();
            for (var e = 0; e < ids.length; e++) {
              if (porId[ids[e]] !== undefined) procesar(objetos.get(porId[ids[e]]), xr, nivel + 1);
            }
          }
          return;
        }
        var ms = mallasDe(g);
        if (ms === null) return;
        if (!ms.length) { sinMalla++; return; }
        ms.forEach(function (m) { emitir(m, xf); });
      }

      for (i = 0; i < objetos.count; i++) {
        var o = objetos.get(i);
        if (o.attributes().isInstanceDefinitionObject) continue;   // va dentro de un bloque
        procesar(o, escala, 0);
      }
      if (!total) {
        throw new Error(sinMalla
          ? 'El archivo de Rhino no trae mallas. En Rhino usa «Guardar como» con la opción de guardar mallas de render (no «Guardar pequeño»), o exporta STL.'
          : 'El archivo de Rhino no tiene sólidos ni mallas, solo curvas o textos.');
      }
      var tri = new Float32Array(total), o2 = 0;
      trozos.forEach(function (t) { tri.set(t, o2); o2 += t.length; });
      return { volumenMm3: volumenDeMalla(tri), caja: cajaDeMalla(tri), malla: tri,
               sinMalla: sinMalla };
    } finally {
      doc.delete();
    }
  }

  /* ============================================================= STEP ===
     CAD (.step/.stp). Se tesela con occt-import-js (LGPL, OpenCascade en
     wasm, ~7 MB), cargado de jsDelivr con versión fija la primera vez que
     alguien suelta un STEP. OCCT convierte las unidades del archivo a mm.  */
  var OCCT_BASE = '/assets/vendor/occt-0.0.23/';
  var occtListo = null;

  function cargarOCCT() {
    if (occtListo) return occtListo;
    occtListo = new Promise(function (ok, mal) {
      if (window.occtimportjs) return ok();
      var s = document.createElement('script');
      s.src = OCCT_BASE + 'occt-import-js.js';
      s.crossOrigin = 'anonymous';
      s.onload = ok;
      s.onerror = function () { mal(new Error('No se pudo cargar el lector de STEP. Revisa tu conexión.')); };
      document.head.appendChild(s);
    }).then(function () {
      return window.occtimportjs({ locateFile: function (f) { return OCCT_BASE + f; } });
    });
    occtListo.catch(function () { occtListo = null; });
    return occtListo;
  }

  async function parseSTEP(buffer) {
    var occt = await cargarOCCT();
    var r = occt.ReadStepFile(new Uint8Array(buffer), { linearUnit: 'millimeter' });
    if (!r || !r.success) throw new Error('El archivo STEP está dañado o no se pudo leer. Expórtalo como STL o mándanoslo por WhatsApp.');
    var trozos = [], total = 0;
    (r.meshes || []).forEach(function (m) {
      var pos = m.attributes && m.attributes.position && m.attributes.position.array;
      if (!pos || !pos.length) return;
      var idx = m.index && m.index.array;
      var n = idx ? idx.length : pos.length / 3, t = new Float32Array(n * 3);
      for (var q = 0; q < n; q++) {
        var v = (idx ? idx[q] : q) * 3;
        t[q * 3] = pos[v]; t[q * 3 + 1] = pos[v + 1]; t[q * 3 + 2] = pos[v + 2];
      }
      trozos.push(t); total += t.length;
    });
    if (!total) throw new Error('El archivo STEP no trae sólidos (solo curvas o superficies sueltas).');
    var tri = new Float32Array(total), o = 0;
    trozos.forEach(function (t) { tri.set(t, o); o += t.length; });
    return { volumenMm3: volumenDeMalla(tri), caja: cajaDeMalla(tri), malla: tri };
  }

  /* =========================================================== geometría */
  function volumenDeMalla(tri) {
    var v = 0;
    for (var i = 0; i < tri.length; i += 9) {
      var ax = tri[i],   ay = tri[i+1], az = tri[i+2];
      var bx = tri[i+3], by = tri[i+4], bz = tri[i+5];
      var cx = tri[i+6], cy = tri[i+7], cz = tri[i+8];
      // producto mixto a · (b × c) / 6
      v += (ax * (by * cz - bz * cy)
          - ay * (bx * cz - bz * cx)
          + az * (bx * cy - by * cx)) / 6;
    }
    return Math.abs(v);
  }

  function limitesDeMalla(tri) {
    var min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (var i = 0; i < tri.length; i += 3) {
      for (var a = 0; a < 3; a++) {
        var val = tri[i + a];
        if (val < min[a]) min[a] = val;
        if (val > max[a]) max[a] = val;
      }
    }
    return { min: min, max: max };
  }

  function cajaDeMalla(tri) {
    var l = limitesDeMalla(tri);
    return [l.max[0] - l.min[0], l.max[1] - l.min[1], l.max[2] - l.min[2]];
  }

  function areaDeMalla(tri) {
    var s = 0;
    for (var i = 0; i < tri.length; i += 9) {
      s += areaDeTriangulo(tri[i], tri[i + 1], tri[i + 2],
                           tri[i + 3], tri[i + 4], tri[i + 5],
                           tri[i + 6], tri[i + 7], tri[i + 8]);
    }
    return s;
  }

  function unirCaja(a, b) {
    if (!a) return b;
    return [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.max(a[2], b[2])];
  }

  /* ================================================== corte automático ===

     Estilo "cut pieces": cuando la pieza (al tamaño final pedido) no cabe
     en la impresora, se reparte en una cuadrícula de celdas de a lo más
     maxMm por lado. Cada triángulo cae entero en su celda o, si cruza un
     plano de corte, se recorta contra la caja de cada celda que toca
     (Sutherland–Hodgman). Es geometría de superficie: suficiente para
     contar secciones, medir cada una y enseñarlas separadas en el visor.

     Ojo: una celda totalmente interior a un sólido macizo no tiene ningún
     triángulo de superficie y no se cuenta. En modelos reales (cascarones)
     no pasa; con un macizo enorme el conteo se queda corto, nunca de más. */

  var EPS_CORTE = 1e-6;

  function recortarPoligono(pts, eje, c, lado) {
    // lado +1 conserva v[eje] >= c; lado -1 conserva v[eje] <= c.
    var out = [], n = pts.length, i;
    for (i = 0; i < n; i++) {
      var a = pts[i], b = pts[(i + 1) % n];
      var da = lado * (a[eje] - c);
      var db = lado * (b[eje] - c);
      if (da >= -EPS_CORTE) out.push(a);
      if ((da >= -EPS_CORTE) !== (db >= -EPS_CORTE)) {
        var t = da / (da - db);
        out.push([a[0] + (b[0] - a[0]) * t,
                  a[1] + (b[1] - a[1]) * t,
                  a[2] + (b[2] - a[2]) * t]);
      }
    }
    return out;
  }

  function areaDeTriangulo(ax, ay, az, bx, by, bz, cx, cy, cz) {
    var ux = bx - ax, uy = by - ay, uz = bz - az;
    var vx = cx - ax, vy = cy - ay, vz = cz - az;
    var nx = uy * vz - uz * vy;
    var ny = uz * vx - ux * vz;
    var nz = ux * vy - uy * vx;
    return 0.5 * Math.sqrt(nx * nx + ny * ny + nz * nz);
  }

  /* Largo del contorno que deja un plano al cortar la malla (eje = valor):
     es lo que hay que pegar y lijar. Un cuello o una cintura dan un
     contorno corto; el pecho, uno largo. */
  function contornoEn(malla, escala, eje, valor, paso) {
    var u = (eje + 1) % 3, v = (eje + 2) % 3, total = 0;
    var pts = [0, 0, 0, 0], np;
    for (var i = 0; i < malla.length; i += 9 * paso) {
      var a = malla[i + eje] * escala, b = malla[i + 3 + eje] * escala, c = malla[i + 6 + eje] * escala;
      if ((a < valor && b < valor && c < valor) || (a > valor && b > valor && c > valor)) continue;
      np = 0;
      var vs = [a, b, c];
      for (var e = 0; e < 3 && np < 4; e++) {
        var p0 = vs[e], p1 = vs[(e + 1) % 3];
        if ((p0 - valor) * (p1 - valor) >= 0 || p0 === p1) continue;
        var t = (valor - p0) / (p1 - p0);
        var o0 = i + e * 3, o1 = i + ((e + 1) % 3) * 3;
        pts[np++] = (malla[o0 + u] + (malla[o1 + u] - malla[o0 + u]) * t) * escala;
        pts[np++] = (malla[o0 + v] + (malla[o1 + v] - malla[o0 + v]) * t) * escala;
      }
      if (np === 4) {
        var dx = pts[2] - pts[0], dy = pts[3] - pts[1];
        total += Math.sqrt(dx * dx + dy * dy);
      }
    }
    return total * paso;
  }

  /* Dónde cortar en un eje: parte del reparto parejo y mueve cada corte,
     dentro de lo que permite la impresora, al punto con el contorno más
     corto (cuello, cintura, tobillo). Así el corte cae donde se pega mejor
     y se nota menos. Cada sección sigue sin pasar de maxMm. */
  function cortesFinos(malla, escala, eje, mn, mx, cuantos, maxMm) {
    var fuera = [];
    if (cuantos < 2) return fuera;
    var largo = mx - mn, celda = largo / cuantos;
    var nTri = malla.length / 9;
    var paso = Math.max(1, Math.floor(nTri / 150000));   // mallas enormes: muestreo
    var MUESTRAS = 40, prev = mn;
    for (var k = 1; k < cuantos; k++) {
      var ideal = mn + celda * k;
      var lo = Math.max(prev + celda * 0.25, mx - (cuantos - k) * maxMm + 1, ideal - celda * 0.4);
      var hi = Math.min(prev + maxMm - 1, ideal + celda * 0.4);
      var mejor = ideal, mejorVal = Infinity;
      if (hi > lo) {
        var base = contornoEn(malla, escala, eje, ideal, paso);
        for (var j = 0; j <= MUESTRAS; j++) {
          var x = lo + (hi - lo) * j / MUESTRAS;
          var val = contornoEn(malla, escala, eje, x, paso);
          // Un pelo de preferencia por el reparto parejo, para no moverse por nada.
          val *= 1 + 0.15 * Math.abs(x - ideal) / celda;
          if (val < mejorVal) { mejorVal = val; mejor = x; }
        }
        if (!(mejorVal < base)) mejor = ideal;
      }
      // Nunca una sección más grande que la impresora, pase lo que pase.
      mejor = Math.min(Math.max(mejor, mx - (cuantos - k) * maxMm), prev + maxMm);
      fuera.push(mejor);
      prev = mejor;
    }
    return fuera;
  }

  /* planos (opcional): posiciones de corte elegidas a mano por eje, en mm
     ya escalados: {x:[...], y:[...], z:[...]}. Sin planos, la cuadrícula
     se reparte pareja para que ninguna sección exceda maxMm. maxMm puede
     ser un número (igual en los 3 ejes) o [x, y, z]: así las secciones
     aprovechan la altura de la impresora, que no es igual a su cama.      */
  function cortarEnPiezas(malla, escala, maxMm, planos, conTapas) {
    if (!malla || malla.length < 9) return null;
    var maxEje = (maxMm && maxMm.length === 3) ? maxMm : [maxMm, maxMm, maxMm];

    var min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    var i, a, v;
    for (i = 0; i < malla.length; i += 3) {
      for (a = 0; a < 3; a++) {
        v = malla[i + a] * escala;
        if (v < min[a]) min[a] = v;
        if (v > max[a]) max[a] = v;
      }
    }
    if (!isFinite(min[0])) return null;

    var dim = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
    var EJES = ['x', 'y', 'z'];
    var bordes = [null, null, null];    // fronteras por eje, extremos incluidos
    var n = [1, 1, 1], totalCeldas = 1;
    for (a = 0; a < 3; a++) {
      var interiores = null;
      if (planos && planos[EJES[a]]) {
        interiores = planos[EJES[a]].filter(function (q) {
          return isFinite(q) && q > min[a] + EPS_CORTE && q < max[a] - EPS_CORTE;
        }).sort(function (q, r) { return q - r; });
      }
      if (interiores === null) {
        var cuantos = Math.max(1, Math.ceil((dim[a] - EPS_CORTE) / maxEje[a]));
        interiores = cortesFinos(malla, escala, a, min[a], max[a], cuantos, maxEje[a]);
      }
      if (conTapas) {
        /* Un plano exactamente sobre vértices deja la rebanada sin cerrar:
           se aparta un pelo (milésimas de mm), como en el cortador. */
        interiores = interiores.map(function (q) {
          var v = q, paso = 3e-4;
          for (var intento = 0; intento < 6; intento++) {
            var choca = false;
            for (var r = a; r < malla.length; r += 3) {
              if (Math.abs(malla[r] * escala - v) < 1e-6) { choca = true; break; }
            }
            if (!choca) break;
            v += paso; paso *= 3;
          }
          return v;
        });
      }
      bordes[a] = [min[a]].concat(interiores);
      bordes[a].push(max[a]);
      n[a] = bordes[a].length - 1;
      totalCeldas *= n[a];
    }
    if (totalCeldas === 1) return null;

    var tam = [dim[0] / n[0], dim[1] / n[1], dim[2] / n[2]];

    function celdaDe(valor, eje) {
      var b = bordes[eje], ultimo = b.length - 2;
      for (var c = 1; c <= ultimo; c++) {
        if (valor < b[c]) return c - 1;
      }
      return ultimo;
    }

    var tris  = new Array(totalCeldas);   // números sueltos por celda
    var areas = new Float64Array(totalCeldas);

    function meter(c, ax, ay, az, bx, by, bz, cx, cy, cz) {
      var arr = tris[c] || (tris[c] = []);
      arr.push(ax, ay, az, bx, by, bz, cx, cy, cz);
      areas[c] += areaDeTriangulo(ax, ay, az, bx, by, bz, cx, cy, cz);
    }

    for (i = 0; i < malla.length; i += 9) {
      var ax = malla[i]     * escala, ay = malla[i + 1] * escala, az = malla[i + 2] * escala;
      var bx = malla[i + 3] * escala, by = malla[i + 4] * escala, bz = malla[i + 5] * escala;
      var cx = malla[i + 6] * escala, cy = malla[i + 7] * escala, cz = malla[i + 8] * escala;

      var i0 = celdaDe(Math.min(ax, bx, cx), 0), i1 = celdaDe(Math.max(ax, bx, cx), 0);
      var j0 = celdaDe(Math.min(ay, by, cy), 1), j1 = celdaDe(Math.max(ay, by, cy), 1);
      var k0 = celdaDe(Math.min(az, bz, cz), 2), k1 = celdaDe(Math.max(az, bz, cz), 2);

      if (i0 === i1 && j0 === j1 && k0 === k1) {
        // Camino rápido: el triángulo vive entero en una sola celda.
        meter((i0 * n[1] + j0) * n[2] + k0, ax, ay, az, bx, by, bz, cx, cy, cz);
        continue;
      }

      for (var ci = i0; ci <= i1; ci++) {
        for (var cj = j0; cj <= j1; cj++) {
          for (var ck = k0; ck <= k1; ck++) {
            var poli = [[ax, ay, az], [bx, by, bz], [cx, cy, cz]];
            poli = recortarPoligono(poli, 0, bordes[0][ci], 1);
            if (poli.length > 2) poli = recortarPoligono(poli, 0, bordes[0][ci + 1], -1);
            if (poli.length > 2) poli = recortarPoligono(poli, 1, bordes[1][cj], 1);
            if (poli.length > 2) poli = recortarPoligono(poli, 1, bordes[1][cj + 1], -1);
            if (poli.length > 2) poli = recortarPoligono(poli, 2, bordes[2][ck], 1);
            if (poli.length > 2) poli = recortarPoligono(poli, 2, bordes[2][ck + 1], -1);
            if (poli.length < 3) continue;

            var c = (ci * n[1] + cj) * n[2] + ck;
            for (var f = 1; f < poli.length - 1; f++) {
              meter(c,
                    poli[0][0], poli[0][1], poli[0][2],
                    poli[f][0], poli[f][1], poli[f][2],
                    poli[f + 1][0], poli[f + 1][1], poli[f + 1][2]);
            }
          }
        }
      }
    }

    /* Celdas con geometría de verdad; las esquirlas numéricas no cuentan. */
    var celdas = [], cajaMayor = null;
    for (var ci2 = 0; ci2 < n[0]; ci2++) {
      for (var cj2 = 0; cj2 < n[1]; cj2++) {
        for (var ck2 = 0; ck2 < n[2]; ck2++) {
          var idx = (ci2 * n[1] + cj2) * n[2] + ck2;
          if (!tris[idx] || areas[idx] < 0.01) continue;
          var t = new Float64Array(tris[idx]);
          var caja = cajaDeMalla(t);
          cajaMayor = unirCaja(cajaMayor, caja);
          celdas.push({ tri: t, caja: caja, ijk: [ci2, cj2, ck2] });
        }
      }
    }
    if (celdas.length < 2) return null;
    if (conTapas) {
      try { taparCeldas(malla, escala, bordes, n, celdas); } catch (e) { /* sin tapas */ }
    }

    return {
      celdas: celdas, n: n, tam: tam, cajaMayor: cajaMayor,
      limites: { min: min, max: max },
      fronteras: { x: bordes[0].slice(1, -1),
                   y: bordes[1].slice(1, -1),
                   z: bordes[2].slice(1, -1) }
    };
  }


  /* ============================================================ tapas
     Una sección cortada queda abierta donde pasó el plano. Para que se vea
     sólida y que esa cara plana se pueda elegir como apoyo, se tapa: se
     rebana el modelo ENTERO en el plano (ahí los contornos siempre
     cierran), se triangula la rebanada y a cada sección le toca el pedazo
     que cae dentro de su rectángulo. Triangulación como la del cortador
     (lazos, agujeros con puente, recorte de orejas). */

  function areaLazo2(pts) {
    var a = 0;
    for (var i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      a += pts[j][0] * pts[i][1] - pts[i][0] * pts[j][1];
    }
    return a / 2;
  }
  function dentroLazo2(pt, pts) {
    var dentro = false;
    for (var i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      var a = pts[i], b = pts[j];
      if ((a[1] > pt[1]) !== (b[1] > pt[1]) &&
          pt[0] < (b[0] - a[0]) * (pt[1] - a[1]) / (b[1] - a[1]) + a[0]) dentro = !dentro;
    }
    return dentro;
  }
  function enTri2(p, a, b, c) {
    var d1 = (p[0] - b[0]) * (a[1] - b[1]) - (a[0] - b[0]) * (p[1] - b[1]);
    var d2 = (p[0] - c[0]) * (b[1] - c[1]) - (b[0] - c[0]) * (p[1] - c[1]);
    var d3 = (p[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (p[1] - a[1]);
    return !(((d1 < 0) || (d2 < 0) || (d3 < 0)) && ((d1 > 0) || (d2 > 0) || (d3 > 0)));
  }
  function orejas2(pts) {
    var idx = [], i;
    for (i = 0; i < pts.length; i++) idx.push(i);
    var tris = [], atorado = 0;
    while (idx.length > 3) {
      var corto = false;
      for (i = 0; i < idx.length; i++) {
        var i0 = idx[(i + idx.length - 1) % idx.length], i1 = idx[i], i2 = idx[(i + 1) % idx.length];
        var a = pts[i0], b = pts[i1], c = pts[i2];
        if ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]) <= 1e-12) continue;
        var limpia = true;
        for (var k = 0; k < idx.length; k++) {
          var iv = idx[k];
          if (iv === i0 || iv === i1 || iv === i2) continue;
          var q = pts[iv];
          if ((q[0] === a[0] && q[1] === a[1]) || (q[0] === b[0] && q[1] === b[1]) ||
              (q[0] === c[0] && q[1] === c[1])) continue;
          if (enTri2(q, a, b, c)) { limpia = false; break; }
        }
        if (!limpia) continue;
        tris.push([i0, i1, i2]); idx.splice(i, 1); corto = true; break;
      }
      if (!corto && ++atorado > 1) throw new Error('sin oreja');
      if (corto) atorado = 0;
    }
    tris.push([idx[0], idx[1], idx[2]]);
    return tris;
  }
  function puentear2(contorno, hueco) {
    var hi = 0, i;
    for (i = 1; i < hueco.length; i++) if (hueco[i][0] > hueco[hi][0]) hi = i;
    var M = hueco[hi], mejorX = Infinity, mejorI = -1;
    for (i = 0; i < contorno.length; i++) {
      var a = contorno[i], b = contorno[(i + 1) % contorno.length];
      if ((a[1] > M[1]) === (b[1] > M[1])) continue;
      var x = a[0] + (M[1] - a[1]) * (b[0] - a[0]) / (b[1] - a[1]);
      if (x >= M[0] - 1e-9 && x < mejorX) { mejorX = x; mejorI = (a[0] > b[0]) ? i : (i + 1) % contorno.length; }
    }
    if (mejorI < 0) throw new Error('sin puente');
    var P = contorno[mejorI], I = [mejorX, M[1]], mejorTan = Infinity;
    for (i = 0; i < contorno.length; i++) {
      var q = contorno[i];
      if (q === P || q[0] < M[0] || !enTri2(q, M, I, P)) continue;
      var tan = Math.abs(q[1] - M[1]) / (q[0] - M[0] || 1e-12);
      if (tan < mejorTan) { mejorTan = tan; mejorI = i; P = contorno[i]; }
    }
    var out = [];
    for (i = 0; i <= mejorI; i++) out.push(contorno[i]);
    for (i = 0; i < hueco.length + 1; i++) out.push(hueco[(hi + i) % hueco.length]);
    out.push(contorno[mejorI]);
    for (i = mejorI + 1; i < contorno.length; i++) out.push(contorno[i]);
    return out;
  }

  /* Rebanada del modelo entero en eje = val, triangulada: lista de
     triángulos [[u,w],[u,w],[u,w]] en CCW (normal hacia +eje). Cada cruce
     de borde se calcula con los extremos en orden fijo, así dos triángulos
     vecinos dan exactamente el mismo punto y los lazos cierran. */
  function rebanada(malla, escala, eje, val) {
    var u = (eje + 1) % 3, w = (eje + 2) % 3, segs = [], i, e;
    function cruce(o0, o1) {
      // orden fijo de los extremos: el mismo punto desde los dos triángulos
      for (var a = 0; a < 3; a++) {
        if (malla[o0 + a] !== malla[o1 + a]) { if (malla[o0 + a] > malla[o1 + a]) { var t0 = o0; o0 = o1; o1 = t0; } break; }
      }
      var p0 = malla[o0 + eje] * escala, p1 = malla[o1 + eje] * escala;
      var t = (val - p0) / (p1 - p0);
      return [(malla[o0 + u] + (malla[o1 + u] - malla[o0 + u]) * t) * escala,
              (malla[o0 + w] + (malla[o1 + w] - malla[o0 + w]) * t) * escala];
    }
    for (i = 0; i < malla.length; i += 9) {
      var pts = [];
      for (e = 0; e < 3; e++) {
        var o0 = i + e * 3, o1 = i + ((e + 1) % 3) * 3;
        var d0 = malla[o0 + eje] * escala - val, d1 = malla[o1 + eje] * escala - val;
        if ((d0 < 0) !== (d1 < 0)) pts.push(cruce(o0, o1));
      }
      if (pts.length === 2) segs.push(pts);
    }
    if (segs.length < 3) return [];
    // Puntos iguales a una diezmilésima de mm: costuras con ruido numérico cierran igual.
    function clave(p) { return Math.round(p[0] * 1e4) + ',' + Math.round(p[1] * 1e4); }
    var mapa = Object.create(null);
    segs.forEach(function (sg, si) {
      for (var f = 0; f < 2; f++) (mapa[clave(sg[f])] || (mapa[clave(sg[f])] = [])).push([si, f]);
    });
    var usado = new Array(segs.length), lazos = [];
    for (i = 0; i < segs.length; i++) {
      if (usado[i]) continue;
      var lazo = [segs[i][0]], si = i, fin = 1, cerrado = false;
      usado[i] = true;
      for (var paso = 0; paso <= segs.length; paso++) {
        var punta = segs[si][fin], c = clave(punta);
        if (c === clave(segs[i][0])) { cerrado = true; break; }
        lazo.push(punta);
        var vec = (mapa[c] || []).filter(function (v) { return !usado[v[0]]; });
        if (!vec.length) break;
        si = vec[0][0]; usado[si] = true; fin = 1 - vec[0][1];
      }
      if (cerrado && lazo.length >= 3 && Math.abs(areaLazo2(lazo)) > 1e-6) lazos.push(lazo);
    }
    if (!lazos.length) return [];
    var prof = lazos.map(function (lz, li) {
      var d = 0;
      for (var lj = 0; lj < lazos.length; lj++) if (lj !== li && dentroLazo2(lz[0], lazos[lj])) d++;
      return d;
    });
    var out = [];
    lazos.forEach(function (lz, li) {
      if (prof[li] % 2) return;
      try {
        var poli = areaLazo2(lz) > 0 ? lz.slice() : lz.slice().reverse();
        lazos.forEach(function (hu, hj) {
          if (prof[hj] !== prof[li] + 1 || !dentroLazo2(hu[0], lz)) return;
          poli = puentear2(poli, areaLazo2(hu) > 0 ? hu.slice().reverse() : hu.slice());
        });
        orejas2(poli).forEach(function (t) { out.push([poli[t[0]], poli[t[1]], poli[t[2]]]); });
      } catch (err) { /* un contorno raro se queda sin tapa; lo demás sigue */ }
    });
    return out;
  }

  /* Pega a cada sección las tapas de sus caras cortadas. */
  function taparCeldas(malla, escala, bordes, n, celdas) {
    var porPlano = {};
    function tapa(eje, k) {
      var cl = eje + '|' + k;
      if (!(cl in porPlano)) porPlano[cl] = rebanada(malla, escala, eje, bordes[eje][k]);
      return porPlano[cl];
    }
    celdas.forEach(function (cel) {
      var extra = [];
      for (var eje = 0; eje < 3; eje++) {
        var u = (eje + 1) % 3, w = (eje + 2) % 3, ijk = cel.ijk;
        // lado de abajo (k = ijk) y lado de arriba (k = ijk + 1) si son cortes
        [[ijk[eje], -1], [ijk[eje] + 1, 1]].forEach(function (par) {
          var k = par[0], signo = par[1];
          if (k <= 0 || k >= n[eje]) return;          // borde del modelo, no corte
          var val = bordes[eje][k];
          tapa(eje, k).forEach(function (t) {
            var poli = t.map(function (q) { var p3 = [0, 0, 0]; p3[eje] = val; p3[u] = q[0]; p3[w] = q[1]; return p3; });
            poli = recortarPoligono(poli, u, bordes[u][ijk[u]], 1);
            if (poli.length > 2) poli = recortarPoligono(poli, u, bordes[u][ijk[u] + 1], -1);
            if (poli.length > 2) poli = recortarPoligono(poli, w, bordes[w][ijk[w]], 1);
            if (poli.length > 2) poli = recortarPoligono(poli, w, bordes[w][ijk[w] + 1], -1);
            if (poli.length < 3) return;
            for (var f = 1; f < poli.length - 1; f++) {
              // normal hacia afuera de la sección: +eje arriba, -eje abajo
              var a = poli[0], b = signo > 0 ? poli[f] : poli[f + 1], c = signo > 0 ? poli[f + 1] : poli[f];
              if (areaDeTriangulo(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]) < 1e-6) continue;
              extra.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
            }
          });
        });
      }
      if (extra.length) {
        var t2 = new Float64Array(cel.tri.length + extra.length);
        t2.set(cel.tri); t2.set(extra, cel.tri.length);
        cel.nTapa = extra.length / 9;
        cel.tri = t2;
      }
    });
  }

  /* Corte por pincel: cada etiqueta pintada es una sección; lo no pintado
     es la sección base. Se separa el modelo por etiquetas, sin planos.    */
  function cortarPorEtiquetas(malla, escala, etiquetas) {
    if (!malla || !etiquetas) return null;
    var nTri = Math.floor(malla.length / 9);
    var grupos = {}, t, e;
    for (t = 0; t < nTri; t++) {
      e = t < etiquetas.length ? etiquetas[t] : 0;
      (grupos[e] || (grupos[e] = [])).push(t);
    }
    var claves = Object.keys(grupos);
    if (claves.length < 2) return null;

    var celdas = [], cajaMayor = null;
    var minG = [Infinity, Infinity, Infinity], maxG = [-Infinity, -Infinity, -Infinity];
    claves.forEach(function (k) {
      var lista = grupos[k];
      var tri = new Float64Array(lista.length * 9), p = 0;
      for (var i = 0; i < lista.length; i++) {
        var o = lista[i] * 9;
        for (var c = 0; c < 9; c++) tri[p++] = malla[o + c] * escala;
      }
      var lim = limitesDeMalla(tri);
      var caja = [lim.max[0] - lim.min[0], lim.max[1] - lim.min[1], lim.max[2] - lim.min[2]];
      cajaMayor = unirCaja(cajaMayor, caja);
      for (var a = 0; a < 3; a++) {
        if (lim.min[a] < minG[a]) minG[a] = lim.min[a];
        if (lim.max[a] > maxG[a]) maxG[a] = lim.max[a];
      }
      /* Normal promedio del grupo: si su centro coincide con el del modelo
         (un parche pintado al frente de una caja), el despiece sale por la
         normal, no por el centro. */
      var nx = 0, ny = 0, nz = 0;
      for (var q = 0; q < tri.length; q += 9) {
        var ux = tri[q + 3] - tri[q], uy = tri[q + 4] - tri[q + 1], uz = tri[q + 5] - tri[q + 2];
        var wx = tri[q + 6] - tri[q], wy = tri[q + 7] - tri[q + 1], wz = tri[q + 8] - tri[q + 2];
        nx += uy * wz - uz * wy;
        ny += uz * wx - ux * wz;
        nz += ux * wy - uy * wx;
      }
      celdas.push({ tri: tri, caja: caja, lim: lim, etiqueta: +k,
                    normal: [nx, ny, nz] });
    });

    /* Despiece: cada sección se aparta del centro en la dirección de su
       propio centro, como en la separación por colores. */
    var centro = [(minG[0] + maxG[0]) / 2, (minG[1] + maxG[1]) / 2, (minG[2] + maxG[2]) / 2];
    var tamM = Math.max(maxG[0] - minG[0], maxG[1] - minG[1], maxG[2] - minG[2]);
    var gap = Math.max(8, Math.min(tamM * 0.14, 45));
    var total = 0;
    celdas.forEach(function (cel) { total += cel.tri.length; });
    var out = new Float64Array(total), pos = 0;
    celdas.forEach(function (cel) {
      var d = [0, 0, 0], lg = 0, a;
      for (a = 0; a < 3; a++) {
        d[a] = (cel.lim.min[a] + cel.lim.max[a]) / 2 - centro[a];
        lg += d[a] * d[a];
      }
      lg = Math.sqrt(lg);
      if (lg < tamM * 0.03 && cel.etiqueta > 0) {
        d = cel.normal.slice();
        lg = Math.sqrt(d[0] * d[0] + d[1] * d[1] + d[2] * d[2]);
      }
      lg = lg || 1;
      for (a = 0; a < 3; a++) d[a] = d[a] / lg * gap;
      for (var i = 0; i < cel.tri.length; i += 3) {
        out[pos++] = cel.tri[i] + d[0];
        out[pos++] = cel.tri[i + 1] + d[1];
        out[pos++] = cel.tri[i + 2] + d[2];
      }
    });

    return { celdas: celdas, cajaMayor: cajaMayor, explotada: out, pincel: true };
  }

  /* Las secciones separadas unos milímetros, para que se vea el corte. */
  function mallaExplotada(corte) {
    if (corte.explotada) return corte.explotada;
    var gap = Math.max(6, Math.min(Math.max(corte.tam[0], corte.tam[1], corte.tam[2]) * 0.10, 28));
    var total = 0, i;
    for (i = 0; i < corte.celdas.length; i++) total += corte.celdas[i].tri.length;

    var out = new Float64Array(total), pos = 0;
    for (i = 0; i < corte.celdas.length; i++) {
      var cel = corte.celdas[i];
      var ox = (cel.ijk[0] - (corte.n[0] - 1) / 2) * gap;
      var oy = (cel.ijk[1] - (corte.n[1] - 1) / 2) * gap;
      var oz = (cel.ijk[2] - (corte.n[2] - 1) / 2) * gap;
      var t = cel.tri;
      for (var k = 0; k < t.length; k += 3) {
        out[pos++] = t[k] + ox;
        out[pos++] = t[k + 1] + oy;
        out[pos++] = t[k + 2] + oz;
      }
    }
    corte.explotada = out;
    return out;
  }

  /* ===================================================== acomodo en camas
     Lo que hace un laminador a mano con una pieza cortada: a cada sección
     se le busca la cara que va abajo (la que pide menos soporte), luego se
     acomodan todas en el menor número de camas posible, girándolas 90° si
     así caben mejor. De ahí salen las camas que se cobran, el soporte que
     se suma y lo que enseña el visor.                                     */

  /* Las 6 maneras de apoyar una pieza: cuál de sus caras queda abajo.
     Todas son rotaciones de verdad (determinante 1), así que no voltean
     la malla al revés. */
  var APOYOS = [
    function (x, y, z) { return [x, y, z]; },      // como viene
    function (x, y, z) { return [x, -y, -z]; },    // de cabeza
    function (x, y, z) { return [-z, y, x]; },     // sobre su lado -X
    function (x, y, z) { return [z, y, -x]; },     // sobre su lado +X
    function (x, y, z) { return [x, -z, y]; },     // sobre su lado -Y
    function (x, y, z) { return [x, z, -y]; }      // sobre su lado +Y
  ];
  var COS_VOLADIZO = Math.cos(Math.PI / 4);   // más de 45° colgando pide soporte
  var DENSIDAD_SOPORTE = 0.12;                // soporte de árbol/rejilla: ~12 % del hueco

  /* Giro que deja la normal n apuntando hacia abajo (0, 0, -1): la cara
     que el cliente eligió queda sobre la cama (Rodrigues). */
  function giroCaraAbajo(n) {
    var lg = Math.sqrt(n[0] * n[0] + n[1] * n[1] + n[2] * n[2]) || 1;
    var ax = n[0] / lg, ay = n[1] / lg, az = n[2] / lg;
    var c = -az;                                  // a · (0, 0, -1)
    if (c < -0.999999) {                          // apunta arriba: media vuelta en X
      return function (x, y, z) { return [x, -y, -z]; };
    }
    var vx = -ay, vy = ax;                        // a × (0, 0, -1), vz = 0
    var k = 1 / (1 + c);
    var m00 = 1 - vy * vy * k, m01 = vx * vy * k, m02 = vy;
    var m10 = vx * vy * k,     m11 = 1 - vx * vx * k, m12 = -vx;
    var m20 = -vy,             m21 = vx,          m22 = 1 - (vx * vx + vy * vy) * k;
    return function (x, y, z) {
      return [m00 * x + m01 * y + m02 * z,
              m10 * x + m11 * y + m12 * z,
              m20 * x + m21 * y + m22 * z];
    };
  }

  /* Qué apoyo deja abajo una cara de corte (plana, sin soporte, buena
     adherencia): es lo primero que haría una persona en el laminador.
     Índices de APOYOS → la cara que queda abajo: -Z, +Z, -X, +X, -Y, +Y. */
  function apoyosEnCorte(celda, n) {
    if (!celda || !celda.ijk || !n) return null;
    var c = celda.ijk;
    return [c[2] > 0, c[2] < n[2] - 1, c[0] > 0, c[0] < n[0] - 1,
            c[1] > 0, c[1] < n[1] - 1];
  }

  /* Hueco bajo los voladizos (mm³), ya girada la pieza. El soporte de un
     voladizo baja hasta lo que tenga debajo: la cama o la misma pieza.
     Para saber qué hay debajo se usa una rejilla de alturas con las caras
     que miran hacia arriba. */
  function soporteDe(r, mn, w, d) {
    var N = 48, cw = Math.max(w, 1) / N, cd = Math.max(d, 1) / N;
    var arriba = [];                     // por celda: alturas de caras que miran arriba
    var colgantes = [];                  // [celda, z, área proyectada]
    for (var t = 0; t < r.length; t += 9) {
      var ux = r[t + 3] - r[t], uy = r[t + 4] - r[t + 1], uz = r[t + 5] - r[t + 2];
      var vx = r[t + 6] - r[t], vy = r[t + 7] - r[t + 1], vz = r[t + 8] - r[t + 2];
      var nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      var lg = Math.sqrt(nx * nx + ny * ny + nz * nz);
      if (!(lg > 0)) continue;
      var cx = (r[t] + r[t + 3] + r[t + 6]) / 3 - mn[0];
      var cy = (r[t + 1] + r[t + 4] + r[t + 7]) / 3 - mn[1];
      var zc = (r[t + 2] + r[t + 5] + r[t + 8]) / 3 - mn[2];
      var ci = Math.min(N - 1, Math.max(0, Math.floor(cx / cw)));
      var cj = Math.min(N - 1, Math.max(0, Math.floor(cy / cd)));
      var celda = ci * N + cj;
      if (nz > 0) (arriba[celda] || (arriba[celda] = [])).push(zc);
      else if (nz / lg <= -COS_VOLADIZO && zc >= 0.5) colgantes.push(celda, zc, -nz / 2);
    }
    var hueco = 0;
    for (var k = 0; k < colgantes.length; k += 3) {
      var zs = arriba[colgantes[k]], z = colgantes[k + 1], piso = 0;
      if (zs) for (var q = 0; q < zs.length; q++) if (zs[q] < z && zs[q] > piso) piso = zs[q];
      hueco += colgantes[k + 2] * (z - piso);
    }
    return hueco;
  }

  /* Prueba los 6 apoyos y se queda con el que cabe en la impresora, deja
     una cara de corte abajo si tiene una, y pide menos soporte; a igual
     soporte, el más bajo (menos capas). Con normalManual (la cara que el
     cliente tocó en el visor) solo se usa ese giro. Devuelve la malla ya
     girada y apoyada en z = 0 con su caja y su soporte en mm³ de material. */
  function orientarSeccion(tri, maq, enCorte, normalManual) {
    var mejor = null;
    var giros = normalManual ? [giroCaraAbajo(normalManual)] : APOYOS;
    for (var o = 0; o < giros.length; o++) {
      var f = giros[o];
      var r = new Float64Array(tri.length);
      var mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
      for (var i = 0; i < tri.length; i += 3) {
        var q = f(tri[i], tri[i + 1], tri[i + 2]);
        for (var a = 0; a < 3; a++) {
          r[i + a] = q[a];
          if (q[a] < mn[a]) mn[a] = q[a];
          if (q[a] > mx[a]) mx[a] = q[a];
        }
      }
      var w = mx[0] - mn[0], d = mx[1] - mn[1], h = mx[2] - mn[2];
      var cabe = h <= maq.alturaMm &&
        ((w <= maq.camaMm && d <= maq.camaMm));
      var soporte = soporteDe(r, mn, w, d) * DENSIDAD_SOPORTE;
      var plana = !normalManual && enCorte && enCorte[o];
      // Cara de corte abajo: plana, pega bien a la cama. Se prefiere,
      // pero no a costa de llenar la pieza de soporte.
      var puntaje = (cabe ? 0 : 1e18) + soporte * (plana ? 0.6 : 1) + h * 0.01;
      if (!mejor || puntaje < mejor.puntaje) {
        mejor = { puntaje: puntaje, malla: r, min: mn, caja: [w, d, h],
                  soporteMm3: soporte, cabe: cabe, apoyo: o, giro: f };
      }
    }
    // Apoyada en el origen: z = 0 es la cama.
    var m = mejor.malla, mn2 = mejor.min;
    for (var k = 0; k < m.length; k += 3) {
      m[k] -= mn2[0]; m[k + 1] -= mn2[1]; m[k + 2] -= mn2[2];
    }
    return { malla: m, caja: mejor.caja, soporteMm3: mejor.soporteMm3,
             cabe: mejor.cabe, apoyo: normalManual ? -1 : mejor.apoyo,
             giro: mejor.giro, min: mn2.slice() };
  }

  /* Acomoda rectángulos (huellas de las piezas) en camas cuadradas con
     MaxRects: cada cama guarda sus huecos libres y cada pieza va al hueco
     donde sobra menos, derecha o girada 90°. items: [{w, d}] en mm.
     Devuelve las camas: [[{i, x, y, girada}], …]. */
  function empacar(items, cama, sep) {
    var orden = items.map(function (it, i) { return i; });
    orden.sort(function (a, b) {
      return items[b].w * items[b].d - items[a].w * items[a].d;
    });
    var lado = cama + sep;
    var camas = [];
    function nuevaCama() {
      var c = { libres: [{ x: 0, y: 0, w: lado, h: lado }], piezas: [] };
      camas.push(c);
      return c;
    }
    function colocar(c, pw, ph) {
      var best = null;
      for (var k = 0; k < c.libres.length; k++) {
        var L = c.libres[k];
        for (var g = 0; g < 2; g++) {
          var w = g ? ph : pw, h = g ? pw : ph;
          if (w > L.w + 1e-6 || h > L.h + 1e-6) continue;
          var sobra = Math.min(L.w - w, L.h - h);
          if (!best || sobra < best.sobra) best = { sobra: sobra, x: L.x, y: L.y, w: w, h: h, girada: !!g };
        }
      }
      if (!best) return null;
      // Partir los huecos que toca la pieza (MaxRects).
      var nuevos = [];
      for (var k2 = 0; k2 < c.libres.length; k2++) {
        var F = c.libres[k2];
        if (best.x >= F.x + F.w || best.x + best.w <= F.x ||
            best.y >= F.y + F.h || best.y + best.h <= F.y) { nuevos.push(F); continue; }
        if (best.x > F.x) nuevos.push({ x: F.x, y: F.y, w: best.x - F.x, h: F.h });
        if (best.x + best.w < F.x + F.w) nuevos.push({ x: best.x + best.w, y: F.y, w: F.x + F.w - best.x - best.w, h: F.h });
        if (best.y > F.y) nuevos.push({ x: F.x, y: F.y, w: F.w, h: best.y - F.y });
        if (best.y + best.h < F.y + F.h) nuevos.push({ x: F.x, y: best.y + best.h, w: F.w, h: F.y + F.h - best.y - best.h });
      }
      // Quitar huecos contenidos en otros.
      c.libres = nuevos.filter(function (A, ia) {
        for (var ib = 0; ib < nuevos.length; ib++) {
          var B = nuevos[ib];
          if (ia !== ib && A.x >= B.x && A.y >= B.y &&
              A.x + A.w <= B.x + B.w && A.y + A.h <= B.y + B.h &&
              (ia > ib || A.w !== B.w || A.h !== B.h || A.x !== B.x || A.y !== B.y)) return false;
        }
        return true;
      });
      return best;
    }
    orden.forEach(function (i) {
      var pw = items[i].w + sep, ph = items[i].d + sep;
      var hecho = null;
      for (var c = 0; c < camas.length && !hecho; c++) {
        var pos = colocar(camas[c], pw, ph);
        if (pos) { camas[c].piezas.push({ i: i, x: pos.x, y: pos.y, girada: pos.girada }); hecho = true; }
      }
      if (!hecho) {
        var nc = nuevaCama();
        var pos2 = colocar(nc, pw, ph);
        // Una pieza más grande que la cama va sola en su cama (no debería pasar).
        nc.piezas.push({ i: i, x: pos2 ? pos2.x : 0, y: pos2 ? pos2.y : 0,
                         girada: pos2 ? pos2.girada : false });
        if (!pos2) nc.libres = [];         // ocupa la cama entera: nadie más cabe
      }
    });
    return camas.map(function (c) { return c.piezas; });
  }

  /* ======================================================= cascarón convexo
     «Apoyar en cara» de Bambu Studio no usa solo las caras planas de la
     malla: envuelve la pieza en su cascarón convexo (como una funda
     estirada) y ofrece cada lado plano de esa funda, aunque toque la pieza
     en unos cuantos puntos (el borde de una base y la punta de un pie).
     Aquí igual. Incremental: cada punto que queda fuera borra las caras
     que ve y se cose al horizonte. */
  function cascaronConvexo(tri) {
    // Puntos únicos; con mallas enormes, una muestra más los extremos.
    var vistos = Object.create(null), pts = [], i;
    for (i = 0; i < tri.length; i += 3) {
      var k = Math.round(tri[i] * 20) + ',' + Math.round(tri[i + 1] * 20) + ',' + Math.round(tri[i + 2] * 20);
      if (vistos[k]) continue;
      vistos[k] = 1;
      pts.push([tri[i], tri[i + 1], tri[i + 2]]);
    }
    var MAX = 2500;
    if (pts.length > MAX) {
      var paso = pts.length / MAX, muestra = [];
      for (var f = 0; f < pts.length; f += paso) muestra.push(pts[Math.floor(f)]);
      // extremos en 26 direcciones: la funda no se encoge por el muestreo
      for (var dx = -1; dx <= 1; dx++) for (var dy = -1; dy <= 1; dy++) for (var dz = -1; dz <= 1; dz++) {
        if (!dx && !dy && !dz) continue;
        var mejor = null, mv = -Infinity;
        for (i = 0; i < pts.length; i++) {
          var v = pts[i][0] * dx + pts[i][1] * dy + pts[i][2] * dz;
          if (v > mv) { mv = v; mejor = pts[i]; }
        }
        muestra.push(mejor);
      }
      pts = muestra;
    }
    if (pts.length < 4) return null;
    function sub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
    function cruz(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
    function punto(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
    var lim = limitesDeMalla(tri);
    var tam = Math.max(lim.max[0] - lim.min[0], lim.max[1] - lim.min[1], lim.max[2] - lim.min[2]) || 1;
    var eps = tam * 1e-7;
    // Tetraedro inicial con puntos bien separados.
    var a0 = 0, a1 = 0;
    for (i = 1; i < pts.length; i++) { if (pts[i][0] < pts[a0][0]) a0 = i; if (pts[i][0] > pts[a1][0]) a1 = i; }
    var lin = sub(pts[a1], pts[a0]), a2 = -1, md = 0;
    for (i = 0; i < pts.length; i++) {
      var c = cruz(lin, sub(pts[i], pts[a0])), dd = punto(c, c);
      if (dd > md) { md = dd; a2 = i; }
    }
    if (a2 < 0) return null;
    var nPl = cruz(sub(pts[a1], pts[a0]), sub(pts[a2], pts[a0])), a3 = -1;
    md = 0;
    for (i = 0; i < pts.length; i++) {
      var dv = Math.abs(punto(nPl, sub(pts[i], pts[a0])));
      if (dv > md) { md = dv; a3 = i; }
    }
    if (a3 < 0 || md < eps * Math.sqrt(punto(nPl, nPl))) return null;
    var centro = [0, 1, 2].map(function (e) { return (pts[a0][e] + pts[a1][e] + pts[a2][e] + pts[a3][e]) / 4; });
    var caras = [];
    function cara(a, b, c2) {
      var n = cruz(sub(pts[b], pts[a]), sub(pts[c2], pts[a]));
      if (punto(n, sub(centro, pts[a])) > 0) { var t = b; b = c2; c2 = t; n = [-n[0], -n[1], -n[2]]; }
      var lg = Math.sqrt(punto(n, n)) || 1;
      n = [n[0] / lg, n[1] / lg, n[2] / lg];
      caras.push({ v: [a, b, c2], n: n, d: punto(n, pts[a]), viva: true });
    }
    cara(a0, a1, a2); cara(a0, a1, a3); cara(a0, a2, a3); cara(a1, a2, a3);
    for (i = 0; i < pts.length; i++) {
      if (i === a0 || i === a1 || i === a2 || i === a3) continue;
      var p = pts[i], visibles = [];
      for (var q = 0; q < caras.length; q++) {
        var cf = caras[q];
        if (cf.viva && punto(cf.n, p) - cf.d > eps) visibles.push(cf);
      }
      if (!visibles.length) continue;
      var aristas = Object.create(null);
      visibles.forEach(function (cf) {
        cf.viva = false;
        for (var e = 0; e < 3; e++) aristas[cf.v[e] + '>' + cf.v[(e + 1) % 3]] = [cf.v[e], cf.v[(e + 1) % 3]];
      });
      Object.keys(aristas).forEach(function (k2) {
        var ar = aristas[k2];
        if (aristas[ar[1] + '>' + ar[0]]) return;          // arista interior
        var n = cruz(sub(pts[ar[1]], pts[ar[0]]), sub(p, pts[ar[0]]));
        var lg = Math.sqrt(punto(n, n));
        if (!(lg > 0)) return;
        n = [n[0] / lg, n[1] / lg, n[2] / lg];
        caras.push({ v: [ar[0], ar[1], i], n: n, d: punto(n, pts[ar[0]]), viva: true });
      });
      if (caras.length > 4 * pts.length + 64) {              // limpieza de vez en cuando
        caras = caras.filter(function (cf) { return cf.viva; });
      }
    }
    return { pts: pts, caras: caras.filter(function (cf) { return cf.viva; }) };
  }

  /* Lados de la funda. Las caras planas grandes (una tapa de corte, una
     base) van solas, con su normal exacta. Lo redondo se reparte en
     parches parejos, como los gajos de un balón: cada faceta chica va con
     la más cercana de 80 direcciones repartidas por igual en la esfera.
     Así, pases el ratón por donde pases, hay una cara de buen tamaño.
     Devuelve {pts, grupos: [{normal, idx, area}]}, idx por tercias. */
  var DIRECCIONES = (function () {
    var n = 80, out = [], dorado = Math.PI * (3 - Math.sqrt(5));
    for (var i = 0; i < n; i++) {
      var y = 1 - 2 * (i + 0.5) / n, r = Math.sqrt(1 - y * y), th = dorado * i;
      out.push([Math.cos(th) * r, y, Math.sin(th) * r]);
    }
    return out;
  })();

  function carasDeFunda(tri) {
    var h = cascaronConvexo(tri);
    if (!h) return null;
    var caras = [], total = 0;
    h.caras.forEach(function (cf) {
      var A = h.pts[cf.v[0]], B = h.pts[cf.v[1]], C = h.pts[cf.v[2]];
      var area = areaDeTriangulo(A[0], A[1], A[2], B[0], B[1], B[2], C[0], C[1], C[2]);
      if (area > 0) { caras.push({ cf: cf, area: area }); total += area; }
    });
    // Planos: facetas coplanares (≤ 1°) que juntas son grandes.
    var cos1 = Math.cos(Math.PI / 180), planos = [];
    caras.forEach(function (x) {
      var n = x.cf.n;
      for (var k = 0; k < planos.length; k++) {
        var P = planos[k];
        if (P.n0[0] * n[0] + P.n0[1] * n[1] + P.n0[2] * n[2] > cos1) { P.lista.push(x); P.area += x.area; return; }
      }
      planos.push({ n0: n.slice(), lista: [x], area: x.area });
    });
    var grupos = [], porDir = {};
    function meter(g, x) {
      var n = x.cf.n;
      g.area += x.area;
      g.nSum[0] += n[0] * x.area; g.nSum[1] += n[1] * x.area; g.nSum[2] += n[2] * x.area;
      g.idx.push(x.cf.v[0], x.cf.v[1], x.cf.v[2]);
    }
    planos.forEach(function (P) {
      if (P.area >= total * 0.02) {                 // cara plana de verdad: sola
        var g = { area: 0, idx: [], nSum: [0, 0, 0] };
        P.lista.forEach(function (x) { meter(g, x); });
        grupos.push(g);
        return;
      }
      P.lista.forEach(function (x) {                // lo redondo: a su gajo
        var n = x.cf.n, mejor = 0, mv = -2;
        for (var d = 0; d < DIRECCIONES.length; d++) {
          var D = DIRECCIONES[d], v = D[0] * n[0] + D[1] * n[1] + D[2] * n[2];
          if (v > mv) { mv = v; mejor = d; }
        }
        var g = porDir[mejor];
        if (!g) { g = porDir[mejor] = { area: 0, idx: [], nSum: [0, 0, 0] }; grupos.push(g); }
        meter(g, x);
      });
    });
    var pts = new Float64Array(h.pts.length * 3);
    h.pts.forEach(function (q, i) { pts[i * 3] = q[0]; pts[i * 3 + 1] = q[1]; pts[i * 3 + 2] = q[2]; });
    return {
      pts: pts,
      grupos: grupos.map(function (g) {
        var lg = Math.sqrt(g.nSum[0] * g.nSum[0] + g.nSum[1] * g.nSum[1] + g.nSum[2] * g.nSum[2]) || 1;
        return { normal: [g.nSum[0] / lg, g.nSum[1] / lg, g.nSum[2] / lg], idx: g.idx, area: g.area };
      })
    };
  }

  /* El plan de impresión de una pieza cortada en una impresora: cada
     sección orientada y todas acomodadas en camas. Se guarda en el corte
     (que ya está en caché por pieza y tamaño) para no rehacerlo. */
  function planDeCorte(corte, maq) {
    var manual = corte._manual || {};
    var clave = maq.camaMm + 'x' + maq.alturaMm + '|' + JSON.stringify(manual);
    if (corte._plan && corte._plan.clave === clave) return corte._plan;
    var secciones = corte.celdas.map(function (c, i) {
      return orientarSeccion(c.tri, maq, apoyosEnCorte(c, corte.n), manual[i] || null);
    });
    var soporte = 0;
    secciones.forEach(function (x) { soporte += x.soporteMm3; });
    var camas = empacar(secciones.map(function (x) { return { w: x.caja[0], d: x.caja[1] }; }),
                        maq.camaMm, CONFIG.separacionMm);
    corte._plan = { clave: clave, secciones: secciones, camas: camas,
                    soporteCm3: soporte / 1000 };
    return corte._plan;
  }

  /* Camas para n juegos: se acomodan las secciones de todos los juegos
     juntas (los huecos de una cama se aprovechan con el siguiente juego).
     Con muchas piezas se calcula un juego y se multiplica. */
  function camasParaJuegos(plan, n, maq) {
    if (n <= 1) return plan.camas.length;
    if (plan.secciones.length * n > 300) return plan.camas.length * n;
    var items = [];
    for (var k = 0; k < n; k++) {
      plan.secciones.forEach(function (x) { items.push({ w: x.caja[0], d: x.caja[1] }); });
    }
    return empacar(items, maq.camaMm, CONFIG.separacionMm).length;
  }

  /* Lo que enseña el visor: las camas una junto a otra y cada sección en
     su cama, ya girada como se va a imprimir. */
  function vistaEnCamas(plan, maq) {
    var cama = maq.camaMm, paso = cama * 1.15;
    var total = 0;
    plan.secciones.forEach(function (x) { total += x.malla.length; });
    var out = new Float64Array(total), pos = 0, centros = [], mapa = [];
    var porFila = Math.max(1, Math.ceil(Math.sqrt(plan.camas.length)));
    plan.camas.forEach(function (piezasCama, b) {
      var bx = (b % porFila) * paso, by = -Math.floor(b / porFila) * paso;
      centros.push([bx + cama / 2, by + cama / 2, 0]);
      piezasCama.forEach(function (pz) {
        var sec = plan.secciones[pz.i], m = sec.malla;
        mapa.push({ sec: pz.i, ini: pos / 9, n: m.length / 9,
                    ox: bx + pz.x, oy: by + pz.y, girada: pz.girada });
        for (var k = 0; k < m.length; k += 3) {
          var x = m[k], y = m[k + 1];
          if (pz.girada) { var t = x; x = sec.caja[1] - y; y = t; }
          out[pos++] = bx + pz.x + x;
          out[pos++] = by + pz.y + y;
          out[pos++] = m[k + 2];
        }
      });
    });
    return { malla: out.subarray(0, pos), camas: centros, mapa: mapa };
  }

  /* ============================================================ precios */

  /* Cuántas copias de una pieza caben acostadas en una cama. Es una
     aproximación por cuadrícula: no reacomoda ni rota las piezas, así que
     se queda corta con formas irregulares. Preferimos quedarnos cortos:
     cobrar de más una cama es mejor que prometer una que no cabe.          */
  function piezasPorCama(caja, maq) {
    if (!caja) return 1;
    maq = maq || maquina(false);
    var s = CONFIG.separacionMm, cama = maq.camaMm;
    var w = caja[0], d = caja[1], h = caja[2];
    if (h > maq.alturaMm) return 0;                    // no cabe de altura
    function cupo(a, b) {
      var na = Math.floor((cama + s) / (a + s));
      var nb = Math.floor((cama + s) / (b + s));
      return (na > 0 && nb > 0) ? na * nb : 0;
    }
    var n = Math.max(cupo(w, d), cupo(d, w));          // probamos girada 90°
    return n;
  }

  /* El costo no escala lineal con la cantidad: preparar el archivo se hace
     una sola vez, y alistar la cama se paga por cama, no por pieza. Si te
     caben 20 piezas en una cama, son 20 piezas con un solo alistado. Con
     corte automático cada modelo son varias secciones: las camas se cuentan
     sobre las secciones y cada sección extra suma su ensamble.

     partesCajas (opcional): cajas de las partes de un modelo de varias
     piezas, ya escaladas. Con eso las camas se cuentan sumando la fracción
     de cama que ocupa cada parte, no como si el juego entero fuera una
     sola pieza del tamaño de la mayor.                                     */
  /* regiones (opcional): número de piezas al cortar el modelo POR COLOR,
     estilo "optimización de color": cada región se imprime en un solo
     color (sin purga) y se pegan al final. Quien llama ya debe haber
     pasado colores=1, medido=null y las cajas de las regiones como
     partesCajas para las camas.                                          */
  function cotizar(volumenCm3, materialKey, relleno, cantidad, caja, corte, partesCajas, placas, areaMm2, colores, medido, regiones, grande) {
    var mat = CONFIG.materiales[materialKey];
    var maq = maquina(grande);
    var gramos, horas, delLaminador = false;
    if (medido && medido.gramos > 0) {
      /* El proyecto viene laminado: gramos y tiempo son los del propio
         laminador del cliente, con purga y soportes ya incluidos. No hay
         estimación que le gane a eso. */
      delLaminador = true;
      gramos = medido.gramos;
      /* En formato grande el tiempo del laminador del cliente no es el de
         nuestra máquina: se rehace con el ritmo de la grande. */
      horas = (medido.horas > 0 && !maq.grande)
        ? medido.horas
        : (medido.gramos / mat.densidad) / maq.velocidadCm3PorHora;
    } else {
      var cm3;
      if (areaMm2 > 0) {
        /* Cascarón real (área × pared) + relleno de lo que queda adentro.
           En piezas chicas o delgadas el cascarón ES casi todo el material:
           un modelo plano de "36 % a relleno de 15 %" las cobra a la mitad. */
        var cascaron = Math.min(volumenCm3, areaMm2 * CONFIG.paredMm / 1000);
        cm3 = cascaron + Math.max(0, volumenCm3 - cascaron) * relleno;
      } else {
        cm3 = volumenCm3 * CONFIG.fraccionSolida(relleno);
      }
      var purga = colores > 1 ? 1 + CONFIG.purgaPorColor * (colores - 1) : 1;
      gramos = cm3 * mat.densidad * purga;
      horas = cm3 / maq.velocidadCm3PorHora;
    }
    /* Pieza cortada: cada sección se orienta y se acomoda en camas de
       verdad; el soporte que piden se suma al material y al tiempo. */
    var plan = (corte && corte.celdas) ? planDeCorte(corte, maq) : null;
    var soporteG = 0;
    if (plan && plan.soporteCm3 > 0) {
      soporteG = plan.soporteCm3 * mat.densidad;
      gramos += soporteG;
      horas += plan.soporteCm3 / maq.velocidadCm3PorHora;
    }
    var material = (gramos / 1000) * mat.precioKg;
    var costoMaquina = horas * maq.tarifaHora;

    var n = Math.max(1, cantidad || 1);
    var secciones = corte ? corte.celdas.length : (regiones > 1 ? regiones : 1);
    var porCama, camas;
    if (!corte && partesCajas && partesCajas.length > 1) {
      var frac = 0;
      for (var pc = 0; pc < partesCajas.length; pc++) {
        var cupoP = piezasPorCama(partesCajas[pc], maq);
        frac += cupoP > 0 ? 1 / cupoP : 1;
      }
      porCama = frac > 0 && frac <= 1 ? Math.floor(1 / frac) : 1;  // juegos por cama
      camas = Math.max(1, Math.ceil(n * frac));
      /* Si el proyecto trae sus placas armadas (Bambu), nunca cobramos
         menos camas de las que el propio archivo dice que necesita: los
         repartos por color no se pueden fusionar en una sola cama. Con
         varias copias sí se aprovechan los huecos de cada placa.          */
      if (placas > 0 && camas < placas) camas = placas;
      /* Al separar por color cada color imprime en su propia corrida:
         nunca menos de una cama por color, sin importar lo chico que sea. */
      if (regiones > 1 && camas < regiones) camas = regiones;
    } else if (plan) {
      camas = camasParaJuegos(plan, n, maq);
      porCama = plan.camas.length === 1
        ? Math.max(1, Math.floor(n / Math.max(1, camas))) : 1;
    } else {
      var cajaPack = corte ? corte.cajaMayor : caja;
      porCama = piezasPorCama(cajaPack, maq);
      camas = porCama > 0 ? Math.ceil(n * secciones / porCama) : n * secciones;
    }
    var ensamble = (corte || regiones > 1)
      ? CONFIG.ensamblePorPieza * (secciones - 1) * n : 0;

    var directo = (material + costoMaquina) * CONFIG.margen * n;
    var total = directo + CONFIG.preparacionPorArchivo
              + CONFIG.alistadoPorCama * camas + ensamble;
    // En pesos enteros: así lo que muestra la página es exactamente lo que se cobra.
    var unitario = Math.round(Math.max(total, CONFIG.minimoPorPieza) / n);

    return {
      gramos: gramos, horas: horas, delLaminador: delLaminador,
      unitario: unitario, total: unitario * n,
      porCama: porCama, camas: camas,
      secciones: secciones, ensamble: ensamble, grande: maq.grande,
      soporteG: soporteG, camasPorJuego: plan ? plan.camas.length : 0
    };
  }

  /* ================================================================= UI */
  var piezas = [];
  /* Gancho de pruebas: expone el motor de geometría para verificarlo desde
     la consola o desde un script. La interfaz no lo usa. Va aquí arriba a
     propósito, antes del `return` que corta cuando no existe el HTML del
     cotizador: así el motor se puede probar en una página vacía. */
  /* El cortador de piezas (/cortador/) carga este archivo solo por el motor:
     al no existir #dropzone en esa página, la interfaz de abajo no corre. */
  window.__emishaQuote = {
    parseSTL: parseSTL, parse3MF: parse3MF, parse3DM: parse3DM,
    volumen: volumenDeMalla, caja: cajaDeMalla, area: areaDeMalla,
    limites: limitesDeMalla, porCama: piezasPorCama,
    cotizar: cotizar, cortar: cortarEnPiezas,
    cortarEtiquetas: cortarPorEtiquetas, explotar: mallaExplotada,
    orientar: orientarSeccion, empacar: empacar, plan: planDeCorte, caras: carasDeFunda,
    config: CONFIG, whatsapp: WHATSAPP
  };

  var zona     = $('#dropzone');
  var input    = $('#file-input');
  var lista    = $('#filelist');
  var vacio    = $('#empty-state');
  var resumen  = $('#resultado');
  var totalEl  = $('#total');
  var detalle  = $('#total-detalle');
  var selMat   = $('#material');
  var selRell  = $('#relleno');
  var btnMail  = $('#solicitar');
  var visor    = $('#visor');
  var lienzo   = $('#visor-lienzo');
  var visorNota = $('#visor-nota');
  if (!zona) return;

  var soportaGL = (function () {
    try {
      var c = document.createElement('canvas');
      return !!(c.getContext('webgl') || c.getContext('experimental-webgl'));
    } catch (e) { return false; }
  })();

  ['dragenter', 'dragover'].forEach(function (ev) {
    zona.addEventListener(ev, function (e) {
      e.preventDefault(); zona.classList.add('is-over');
    });
  });
  ['dragleave', 'drop'].forEach(function (ev) {
    zona.addEventListener(ev, function (e) {
      e.preventDefault(); zona.classList.remove('is-over');
    });
  });
  zona.addEventListener('drop', function (e) { agregar(e.dataTransfer.files); });
  zona.addEventListener('click', function () { input.click(); });
  zona.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); }
  });
  input.addEventListener('change', function () { agregar(input.files); input.value = ''; });
  [selMat, selRell].forEach(function (el) { el.addEventListener('change', refrescar); });

  /* ------------------------------------------------- escala y corte --- */

  function coloresDistintos(partes) {
    if (!partes) return 1;
    var vistos = {}, n = 0;
    function ver(c) {
      if (!c) return;
      var k = c.join(',');
      if (!vistos[k]) { vistos[k] = 1; n++; }
    }
    for (var i = 0; i < partes.length; i++) {
      ver(partes[i].color);
      var rgs = partes[i].rangos || [];
      for (var j = 0; j < rgs.length; j++) ver(rgs[j].color);
    }
    return n || 1;
  }

  function escalaDe(p) {
    if (!(p.tamanoNatural > 0)) return 1;
    var d = p.tamanoDeseado || p.tamanoNatural;
    if (Math.abs(d - p.tamanoNatural) < 0.5) return 1;   // “el mismo tamaño”
    return d / p.tamanoNatural;
  }

  /* El corte se decide en este orden: el pincel del usuario mana sobre
     todo; luego el corte automático (con los planos que el usuario haya
     movido) cuando la pieza —al tamaño pedido— no cabe en la impresora ni
     girada. Se guarda por clave porque cortar una malla grande cuesta
     trabajo y el usuario mueve los números seguido.                        */
  /* ¿Va a la impresora de formato grande? Sí cuando la pieza —o la mayor
     de las partes de un proyecto— no cabe en la Bambu ni girada. Si el
     cliente pintó sus propias secciones, se respeta su plan en la Bambu. */
  function esGrande(p, s, cajaE) {
    if (p.pincelListo && p.pincel) return false;
    var cajas = cajasEscaladas(p, s) || [cajaE];
    for (var i = 0; i < cajas.length; i++) {
      if (piezasPorCama(cajas[i]) === 0) return true;
    }
    return false;
  }

  function corteDe(p, s) {
    p._grande = false;
    if (!p.malla) return null;

    if (p.pincelListo && p.pincel) {
      var clavePin = 'pin|' + s.toFixed(4) + '|' + (p.pincelVersion || 0);
      if (!p._cortePin || p._cortePin.clave !== clavePin) {
        p._cortePin = { clave: clavePin,
                        datos: cortarPorEtiquetas(p.malla, s, p.pincel) };
      }
      if (p._cortePin.datos) return p._cortePin.datos;
    }

    var cajaE = [p.caja[0] * s, p.caja[1] * s, p.caja[2] * s];
    p._grande = esGrande(p, s, cajaE);
    var maq = maquina(p._grande);
    if (piezasPorCama(cajaE, maq) > 0) return null;
    var lim = [maq.camaMm - CONFIG.margenCorteMm, maq.camaMm - CONFIG.margenCorteMm,
               maq.alturaMm - CONFIG.margenCorteMm];
    var planos = (p.planos && p._planosEscala === s) ? p.planos : null;
    var clave = s.toFixed(4) + '|' + lim + '|'
              + (planos ? JSON.stringify(planos) : 'auto');
    if (!p._corte || p._corte.clave !== clave) {
      p._corte = { clave: clave, datos: cortarEnPiezas(p.malla, s, lim, planos, true) };
    }
    return p._corte.datos;
  }

  /* ------------------------------------------------------- visor 3D --- */

  var visorCtrl = null, visorSel = -1, visorClave = '', visorPiezaAnt = -1;
  var visorModo = 'ver';               // 'ver' | 'editar' | 'pincel'
  var timerPlanos = null;

  /* Secciones del pincel: 0 = borrador (sin sección). */
  var SECCIONES_PINCEL = [
    { nombre: 'A', color: [0.86, 0.26, 0.22] },
    { nombre: 'B', color: [0.12, 0.47, 0.75] },
    { nombre: 'C', color: [0.24, 0.65, 0.36] },
    { nombre: 'D', color: [0.92, 0.55, 0.10] }
  ];
  var pincelSeccion = 1;               // 1..4, 0 = borrador
  var pincelRadio = 34;

  function piezaVisible() {
    if (visorSel >= 0 && piezas[visorSel] && piezas[visorSel].malla) return visorSel;
    for (var i = piezas.length - 1; i >= 0; i--) {
      if (piezas[i].malla) return i;
    }
    return -1;
  }

  /* Trozos de colores de la pieza entera, en el MISMO orden de p.malla:
     el pincel depende de que el índice de triángulo del visor coincida
     con el de la malla. */
  function trozosEnteros(p, s, separar) {
    var conColor = p.partes && p.partes.some(function (x) {
      return x.color || (x.rangos && x.rangos.some(function (r) { return r.color; }));
    });
    if (!conColor) return escalarMalla(p.malla, s);
    var datos = [];
    p.partes.forEach(function (x) {
      rangosDe(x).forEach(function (rg) {
        var tri = escalarMalla(x.malla.subarray(rg.ini, rg.fin), s);
        var col = rg.color || x.color;
        if (separar) {
          var d = separar[col ? col.join(',') : 'base'];
          if (d && (d[0] || d[1] || d[2])) {
            var mov = new Float64Array(tri.length);
            for (var mv = 0; mv < tri.length; mv += 3) {
              mov[mv]     = tri[mv]     + d[0];
              mov[mv + 1] = tri[mv + 1] + d[1];
              mov[mv + 2] = tri[mv + 2] + d[2];
            }
            tri = mov;
          }
        }
        datos.push({ tri: tri, color: col });
      });
    });
    return datos;
  }

  function actualizarVisor() {
    if (!visor || !lienzo) return;
    var idx = piezaVisible();
    var puede = idx >= 0 && soportaGL && window.EmishaPreview;
    visor.classList.toggle('is-hidden', !puede);

    piezas.forEach(function (p, i) {
      if (p._rowEl) p._rowEl.classList.toggle('filerow--activa', puede && i === idx && piezas.length > 1);
    });
    if (!puede) { actualizarBarraVisor(null, null); return; }

    var p = piezas[idx];
    if (idx !== visorPiezaAnt) {
      visorPiezaAnt = idx;
      visorModo = 'ver';
      if (visorCtrl) visorCtrl.reencuadrar();
    }
    var s = escalaDe(p);
    var corte = corteDe(p, s);
    if (visorModo === 'editar' && (!corte || corte.pincel)) visorModo = 'ver';

    var clave = idx + '|' + p.nombre + '|' + s.toFixed(4) + '|' + visorModo + '|'
              + (corte ? (corte.pincel ? p._cortePin.clave : p._corte.clave) : 'entera')
              + (!corte && p.porColor ? '|pc' : '')
              + '|' + (p.pincelVersion || 0);
    if (clave === visorClave) {
      ponerNotaVisor(p, corte);
      actualizarBarraVisor(p, corte);
      return;
    }
    visorClave = clave;

    /* Ver: el resultado (cortada => despiece; entera => sobre la cama).
       Editar: la pieza entera con los planos de corte encima.
       Pincel: la pieza entera y se pinta sobre ella. */
    var datos, opciones;
    if (visorModo === 'ver' && corte) {
      /* Cortada: cada sección en su cama, girada como se va a imprimir. */
      var maqV = maquina(p._grande);
      var vista = vistaEnCamas(planDeCorte(corte, maqV), maqV);
      vistaMapa = { corte: corte, mapa: vista.mapa, maq: maqV, plan: planDeCorte(corte, maqV) };
      datos = vista.malla;
      opciones = { camaMm: maqV.camaMm, alturaMm: maqV.alturaMm, camas: vista.camas, quieto: true };
    } else if (visorModo === 'editar') {
      datos = trozosEnteros(p, s, null);
      opciones = { camaMm: maquina(p._grande).camaMm, alturaMm: maquina(p._grande).alturaMm,
                   camas: centrosDePlacas(p, s),
                   planos: corte ? corte.fronteras : null };
    } else if (visorModo === 'pincel') {
      datos = trozosEnteros(p, s, null);
      opciones = { camaMm: maquina(p._grande).camaMm, alturaMm: maquina(p._grande).alturaMm,
                   camas: centrosDePlacas(p, s) };
    } else {
      var separar = p.porColor ? desplazamientosPorColor(p, s) : null;
      datos = trozosEnteros(p, s, separar);
      opciones = { camaMm: maquina(p._grande).camaMm, alturaMm: maquina(p._grande).alturaMm,
                   camas: centrosDePlacas(p, s) };
    }
    if (!visorCtrl) visorCtrl = window.EmishaPreview.montar(lienzo, datos, opciones);
    else visorCtrl.actualizar(datos, opciones);

    if (visorModo === 'pincel') {
      visorCtrl.pincel(pincelRadio, function (indices) { alPintarPincel(p, indices); });
      repintarMarcas(p);
    } else {
      visorCtrl.pincel(0);
    }
    /* Como «apoyar en cara» de Bambu Studio: con la pieza cortada en sus
       camas, un clic en una cara la deja sobre la cama. */
    if (visorCtrl.elegir) {
      visorCtrl.elegir((visorModo === 'ver' && corte) ? alApoyarCara : null);
    }
    caraSobre = null;
    if (visorCtrl.superponer) visorCtrl.superponer(null);
    if (visorCtrl.sobre) {
      visorCtrl.sobre((visorModo === 'ver' && corte) ? alSobreCara : null);
    }
    ponerNotaVisor(p, corte);
    actualizarBarraVisor(p, corte);
  }

  function escalarMalla(m, s) {
    if (s === 1) return m;
    var out = new Float64Array(m.length);
    for (var i = 0; i < m.length; i++) out[i] = m[i] * s;
    return out;
  }

  function cajasEscaladas(p, s) {
    if (!p.partes || p.partes.length < 2) return null;
    return p.partes.map(function (x) {
      return [x.caja[0] * s, x.caja[1] * s, x.caja[2] * s];
    });
  }

  /* Los datos del laminador valen tal cual solo si la pieza va al tamaño
     original, sin corte y sin separar por color: cambiada ya no es el mismo
     trabajo que se laminó, y se vuelve a estimar por geometría. */
  function medidoDe(p, s, corte) {
    if (s !== 1 || corte || p.porColor || !(p.gramosSlicer > 0)) return null;
    return { gramos: p.gramosSlicer, horas: p.horasSlicer || 0 };
  }

  function rangosDe(x) {
    return (x.rangos && x.rangos.length)
      ? x.rangos
      : [{ ini: 0, fin: x.malla.length, color: x.color, pintado: 0 }];
  }

  /* Cada región de color se aparta del centro del modelo en la dirección
     de su propio centro: el clásico despiece. La región más grande (el
     cuerpo) casi no se mueve; los detalles se apartan más.               */
  function desplazamientosPorColor(p, s) {
    var regiones = regionesPorColor(p);
    if (!regiones) return null;
    var min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    var i, a;
    for (i = 0; i < regiones.length; i++) {
      for (a = 0; a < 3; a++) {
        if (regiones[i].min[a] < min[a]) min[a] = regiones[i].min[a];
        if (regiones[i].max[a] > max[a]) max[a] = regiones[i].max[a];
      }
    }
    var centro = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
    var tam = Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2]) * s;
    var gap = Math.max(8, Math.min(tam * 0.12, 40));
    var por = {};
    for (i = 0; i < regiones.length; i++) {
      var g = regiones[i];
      var d = [0, 0, 0], lg = 0;
      for (a = 0; a < 3; a++) {
        d[a] = (g.min[a] + g.max[a]) / 2 - centro[a];
        lg += d[a] * d[a];
      }
      lg = Math.sqrt(lg);
      var clave = g.color ? g.color.join(',') : 'base';
      por[clave] = lg > 1e-6
        ? [d[0] / lg * gap, d[1] / lg * gap, d[2] / lg * gap]
        : [0, 0, 0];
    }
    return por;
  }

  /* Optimización de color, estilo dora: el modelo se separa en una región
     por cada color y cada región se imprime aparte, en un solo color y sin
     purga del AMS, para ensamblarse y pegarse al final. Las regiones ya
     las conocemos: son los mismos tramos que pintan el visor. Devuelve
     null si el modelo es de un solo color.                               */
  function regionesPorColor(p) {
    if (!p.partes || !(p.coloresUsados > 1)) return null;
    if (p._regiones) return p._regiones;
    var por = {};
    p.partes.forEach(function (x) {
      rangosDe(x).forEach(function (rg) {
        if (rg.limites === undefined) {
          rg.limites = (rg.fin > rg.ini)
            ? limitesDeMalla(x.malla.subarray(rg.ini, rg.fin))
            : null;
        }
        if (!rg.limites) return;
        var clave = rg.color ? rg.color.join(',') : 'base';
        var g = por[clave];
        if (!g) {
          por[clave] = { color: rg.color,
                         min: rg.limites.min.slice(), max: rg.limites.max.slice() };
          return;
        }
        for (var a = 0; a < 3; a++) {
          if (rg.limites.min[a] < g.min[a]) g.min[a] = rg.limites.min[a];
          if (rg.limites.max[a] > g.max[a]) g.max[a] = rg.limites.max[a];
        }
      });
    });
    var lista = Object.keys(por).map(function (k) { return por[k]; });
    p._regiones = lista.length > 1 ? lista : null;
    return p._regiones;
  }

  /* Una cama por cada placa del proyecto Bambu, centrada bajo lo que esa
     placa contiene — así el visor enseña las camas donde de verdad están,
     no una cuadrícula inventada. Sin placas devuelve null y el visor cae
     al mosaico automático. */
  function centrosDePlacas(p, s) {
    if (!p.partes || !p.placas) return null;
    var por = {};
    p.partes.forEach(function (x) {
      if (x.placa === null || !x.limites) return;
      var g = por[x.placa];
      if (!g) {
        g = por[x.placa] = {
          min: x.limites.min.slice(),
          max: x.limites.max.slice()
        };
        return;
      }
      for (var a = 0; a < 3; a++) {
        if (x.limites.min[a] < g.min[a]) g.min[a] = x.limites.min[a];
        if (x.limites.max[a] > g.max[a]) g.max[a] = x.limites.max[a];
      }
    });
    var claves = Object.keys(por);
    if (!claves.length) return null;
    return claves.map(function (k) {
      var g = por[k];
      return [(g.min[0] + g.max[0]) / 2 * s,
              (g.min[1] + g.max[1]) / 2 * s,
              g.min[2] * s];
    });
  }

  var vistaMapa = null;   // triángulos del visor -> sección del corte
  var caraSobre = null;    // la cara de funda bajo el ratón: {sec, cara}
  var COLOR_CARA = [0.30, 0.62, 1.0, 0.5];
  var COLOR_NO_CABE = [1.0, 0.35, 0.30, 0.45];

  /* ¿Cabe en la impresora apoyada en esa cara? Solo se gira la caja. */
  function cabeEnCara(tri, normal, maq) {
    var f = giroCaraAbajo(normal);
    var mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
    for (var i = 0; i < tri.length; i += 3) {
      var q = f(tri[i], tri[i + 1], tri[i + 2]);
      for (var a = 0; a < 3; a++) { if (q[a] < mn[a]) mn[a] = q[a]; if (q[a] > mx[a]) mx[a] = q[a]; }
    }
    return mx[2] - mn[2] <= maq.alturaMm && mx[0] - mn[0] <= maq.camaMm && mx[1] - mn[1] <= maq.camaMm;
  }

  /* Por sección: los puntos de su funda ya donde el visor los dibuja
     (girada y puesta en su cama) y sus caras, cada una marcada si así cabe
     en la impresora. Se calcula al primer paso del ratón. */
  function carasEnVista() {
    if (!vistaMapa) return [];
    if (vistaMapa.caras) return vistaMapa.caras;
    var maq = vistaMapa.maq, plan = vistaMapa.plan, lista = [];
    vistaMapa.mapa.forEach(function (e) {
      var cel = vistaMapa.corte.celdas[e.sec], sec = plan.secciones[e.sec];
      if (cel._funda === undefined) cel._funda = carasDeFunda(cel.tri);
      var f = cel._funda;
      if (!f) return;
      var clave = maq.camaMm + 'x' + maq.alturaMm;
      f.grupos.forEach(function (g) {
        if (g._cabeClave !== clave) { g._cabe = cabeEnCara(cel.tri, g.normal, maq); g._cabeClave = clave; }
      });
      var giro = function (x, y, z) {               // solo giro: para normales
        var q = sec.giro(x, y, z);
        return e.girada ? [-q[1], q[0], q[2]] : q;
      };
      var vis = new Float64Array(f.pts.length);
      for (var i = 0; i < f.pts.length; i += 3) {
        var q = sec.giro(f.pts[i], f.pts[i + 1], f.pts[i + 2]);
        var qx = q[0] - sec.min[0], qy = q[1] - sec.min[1], qz = q[2] - sec.min[2];
        if (e.girada) { var t = qx; qx = sec.caja[1] - qy; qy = t; }
        vis[i] = e.ox + qx; vis[i + 1] = e.oy + qy; vis[i + 2] = qz;
      }
      var lim = limitesDeMalla(cel.tri);
      lista.push({ sec: e.sec, funda: f, vis: vis, giro: giro,
                   aire: Math.max(lim.max[0] - lim.min[0], lim.max[1] - lim.min[1], lim.max[2] - lim.min[2]) * 0.003 });
    });
    vistaMapa.caras = lista;
    return lista;
  }

  /* La cara de funda bajo el cursor: la más cercana a la cámara, de frente.
     Cada punto se proyecta una sola vez por movimiento del ratón. */
  function caraBajo(x, y) {
    if (!visorCtrl || !visorCtrl.proyectar) return null;
    var mejor = null, mejorZ = Infinity;
    carasEnVista().forEach(function (s0) {
      var n = s0.vis.length / 3, sp = new Float64Array(n * 3), ok = new Uint8Array(n), i;
      for (i = 0; i < n; i++) {
        var q = visorCtrl.proyectar([s0.vis[i * 3], s0.vis[i * 3 + 1], s0.vis[i * 3 + 2]]);
        if (q) { sp[i * 3] = q[0]; sp[i * 3 + 1] = q[1]; sp[i * 3 + 2] = q[2]; ok[i] = 1; }
      }
      s0.funda.grupos.forEach(function (g, gi) {
        var idx = g.idx;
        for (var k = 0; k < idx.length; k += 3) {
          var ia = idx[k], ib = idx[k + 1], ic = idx[k + 2];
          if (!ok[ia] || !ok[ib] || !ok[ic]) continue;
          var ax = sp[ia * 3], ay = sp[ia * 3 + 1], bx = sp[ib * 3], by = sp[ib * 3 + 1], cx = sp[ic * 3], cy = sp[ic * 3 + 1];
          // de frente: en pantalla (y hacia abajo) queda en sentido horario
          if ((bx - ax) * (cy - ay) - (by - ay) * (cx - ax) > -1e-6) continue;
          var d0 = (bx - ax) * (y - ay) - (by - ay) * (x - ax);
          var d1 = (cx - bx) * (y - by) - (cy - by) * (x - bx);
          var d2 = (ax - cx) * (y - cy) - (ay - cy) * (x - cx);
          if (!((d0 <= 0 && d1 <= 0 && d2 <= 0) || (d0 >= 0 && d1 >= 0 && d2 >= 0))) continue;
          var z = (sp[ia * 3 + 2] + sp[ib * 3 + 2] + sp[ic * 3 + 2]) / 3;
          if (z < mejorZ) { mejorZ = z; mejor = { s0: s0, g: g, gi: gi }; }
          break;
        }
      });
    });
    return mejor;
  }

  /* Triángulos del parche para dibujarlo encima, un pelo hacia afuera. */
  function capaDeCara(c) {
    var n = c.s0.giro(c.g.normal[0], c.g.normal[1], c.g.normal[2]), a = c.s0.aire;
    var idx = c.g.idx, v = c.s0.vis, out = new Float64Array(idx.length * 3);
    for (var k = 0; k < idx.length; k++) {
      out[k * 3] = v[idx[k] * 3] + n[0] * a;
      out[k * 3 + 1] = v[idx[k] * 3 + 1] + n[1] * a;
      out[k * 3 + 2] = v[idx[k] * 3 + 2] + n[2] * a;
    }
    return out;
  }

  function alSobreCara(t, x, y) {
    var c = (x === undefined) ? null : caraBajo(x, y);
    var clave = c ? c.s0.sec + '|' + c.gi : null;
    if (clave === (caraSobre && caraSobre.clave)) return;
    caraSobre = c ? { clave: clave, sec: c.s0.sec, cara: c.g, cabe: c.g._cabe } : null;
    if (!visorCtrl) return;
    if (lienzo) lienzo.style.cursor = c ? (c.g._cabe ? 'pointer' : 'not-allowed') : '';
    if (visorCtrl.superponer) {
      visorCtrl.superponer(c ? capaDeCara(c) : null, c && !c.g._cabe ? COLOR_NO_CABE : COLOR_CARA);
    }
  }

  function alApoyarCara(t) {
    if (!vistaMapa) return;
    var corte = vistaMapa.corte, c = caraSobre;
    if (!c) {
      if (t < 0) {                 // clic en el fondo: vuelve el acomodo automático
        if (corte._manual && Object.keys(corte._manual).length) {
          corte._manual = {};
          visorClave = '';
          refrescar();
        }
      }
      return;
    }
    if (!c.cabe) {
      if (visorNota) visorNota.textContent = 'Apoyada en esa cara la sección no cabe en la impresora '
        + '(las caras en rojo). Elige una azul.';
      return;
    }
    var n = c.cara.normal;
    corte._manual = corte._manual || {};
    corte._manual[c.sec] = [+n[0].toFixed(4), +n[1].toFixed(4), +n[2].toFixed(4)];
    caraSobre = null;
    if (visorCtrl && visorCtrl.superponer) visorCtrl.superponer(null);
    visorClave = '';            // fuerza a redibujar con el nuevo acomodo
    refrescar();
  }

  function ponerNotaVisor(p, corte) {
    if (!visorNota) return;
    if (visorModo === 'pincel') {
      visorNota.textContent = p.nombre + ' — pinta las secciones sobre la pieza · '
        + 'Shift+arrastrar mueve la vista';
      return;
    }
    if (visorModo === 'editar') {
      visorNota.textContent = p.nombre + ' — mueve cada plano con su barra · '
        + 'arrastra para girar · Shift+arrastrar mueve';
      return;
    }
    visorNota.textContent = corte
      ? p.nombre + ' — se corta en ' + corte.celdas.length
        + ' secciones para armar · clic en una cara para apoyarla en la cama'
        + (corte._manual && Object.keys(corte._manual).length
            ? ' (clic en el fondo vuelve al acomodo automático)' : '')
        + ' · arrastra para girar · Shift+arrastrar mueve'
      : p.nombre + ' — arrastra para girar · rueda o pellizco acerca · Shift+arrastrar mueve';
  }

  /* ----------------------------- barra del visor: modos, planos, pincel */

  var btnVer     = $('#modo-ver');
  var btnEditar  = $('#modo-editar');
  var btnPincel  = $('#modo-pincel');
  var btnReiniciar = $('#corte-reset');
  var panelPlanos  = $('#planos-panel');
  var panelPincel  = $('#pincel-panel');

  function cambiarModo(m) {
    visorModo = m;
    refrescar();
  }
  if (btnVer)    btnVer.addEventListener('click', function () { cambiarModo('ver'); });
  if (btnEditar) btnEditar.addEventListener('click', function () { cambiarModo('editar'); });
  if (btnPincel) btnPincel.addEventListener('click', function () { cambiarModo('pincel'); });
  if (btnReiniciar) btnReiniciar.addEventListener('click', function () {
    var idx = piezaVisible();
    if (idx < 0) return;
    var p = piezas[idx];
    p.planos = null; p._planosEscala = null;
    p.pincel = null; p.pincelListo = false;
    p.pincelVersion = (p.pincelVersion || 0) + 1;
    if (visorCtrl) visorCtrl.desmarcar();
    refrescar();
  });

  function actualizarBarraVisor(p, corte) {
    var barra = $('#visor-barra');
    if (!barra) return;
    barra.classList.toggle('is-hidden', !p);
    if (!p) {
      if (panelPlanos) panelPlanos.classList.add('is-hidden');
      if (panelPincel) panelPincel.classList.add('is-hidden');
      return;
    }
    [[btnVer, 'ver'], [btnEditar, 'editar'], [btnPincel, 'pincel']].forEach(function (par) {
      if (par[0]) par[0].classList.toggle('visor-btn--activo', visorModo === par[1]);
    });
    if (btnEditar) btnEditar.disabled = !(corte && !corte.pincel);
    if (btnReiniciar) btnReiniciar.disabled = !(p.planos || p.pincelListo || (p.pincel && p.pincel.some(function (e) { return e; })));

    if (panelPlanos) {
      var mostrarPlanos = visorModo === 'editar' && corte && !corte.pincel;
      panelPlanos.classList.toggle('is-hidden', !mostrarPlanos);
      if (mostrarPlanos) construirSlidersPlanos(p, corte);
      else panelPlanos.innerHTML = '';
    }
    if (panelPincel) {
      panelPincel.classList.toggle('is-hidden', visorModo !== 'pincel');
      if (visorModo === 'pincel' && !panelPincel.childNodes.length) construirPanelPincel();
    }
  }

  function construirSlidersPlanos(p, corte) {
    var s = escalaDe(p);
    panelPlanos.innerHTML = '';
    var EJES = ['x', 'y', 'z'];
    var NOMBRES = { x: 'Ancho (X)', y: 'Fondo (Y)', z: 'Alto (Z)' };
    EJES.forEach(function (eje, a) {
      var lista = corte.fronteras[eje];
      if (!lista || !lista.length) return;
      var lo = corte.limites.min[a] + 1, hi = corte.limites.max[a] - 1;
      lista.forEach(function (valor, i) {
        var fila = document.createElement('div');
        fila.className = 'plano-fila';
        var eti = document.createElement('span');
        eti.textContent = NOMBRES[eje] + ' · corte ' + (i + 1);
        var rango = document.createElement('input');
        rango.type = 'range';
        rango.min = lo.toFixed(0); rango.max = hi.toFixed(0);
        rango.step = '1'; rango.value = Math.round(valor);
        var num = document.createElement('span');
        num.className = 'plano-mm';
        num.textContent = Math.round(valor - corte.limites.min[a]) + ' mm';
        rango.addEventListener('input', function () {
          var v = parseFloat(rango.value);
          num.textContent = Math.round(v - corte.limites.min[a]) + ' mm';
          if (!p.planos || p._planosEscala !== s) {
            p.planos = { x: corte.fronteras.x.slice(),
                         y: corte.fronteras.y.slice(),
                         z: corte.fronteras.z.slice() };
            p._planosEscala = s;
          }
          p.planos[eje][i] = v;
          /* la línea se mueve en vivo; el recorte y el precio, con calma */
          if (visorCtrl) visorCtrl.configurar({
            camaMm: maquina(p._grande).camaMm, alturaMm: maquina(p._grande).alturaMm,
            camas: centrosDePlacas(p, s), planos: p.planos
          });
          clearTimeout(timerPlanos);
          timerPlanos = setTimeout(refrescar, 300);
        });
        fila.appendChild(eti); fila.appendChild(rango); fila.appendChild(num);
        panelPlanos.appendChild(fila);
      });
    });
  }

  function construirPanelPincel() {
    panelPincel.innerHTML = '';
    var eti = document.createElement('span');
    eti.textContent = 'Sección:';
    panelPincel.appendChild(eti);

    var botones = [];
    function botonSeccion(nombre, colorCss, valor) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'pincel-sec';
      b.textContent = nombre;
      if (colorCss) b.style.background = colorCss;
      b.addEventListener('click', function () {
        pincelSeccion = valor;
        botones.forEach(function (x) { x.classList.remove('pincel-sec--activo'); });
        b.classList.add('pincel-sec--activo');
      });
      botones.push(b);
      panelPincel.appendChild(b);
      return b;
    }
    SECCIONES_PINCEL.forEach(function (sec, i) {
      var css = 'rgb(' + sec.color.map(function (c) { return Math.round(c * 255); }).join(',') + ')';
      var b = botonSeccion(sec.nombre, css, i + 1);
      if (i + 1 === pincelSeccion) b.classList.add('pincel-sec--activo');
    });
    botonSeccion('Borrar', '', 0);

    var etiT = document.createElement('span');
    etiT.textContent = 'Tamaño:';
    panelPincel.appendChild(etiT);
    var rango = document.createElement('input');
    rango.type = 'range'; rango.min = '10'; rango.max = '90';
    rango.value = pincelRadio;
    rango.addEventListener('input', function () {
      pincelRadio = parseInt(rango.value, 10) || 34;
      var idx = piezaVisible();
      if (visorCtrl && idx >= 0 && visorModo === 'pincel') {
        visorCtrl.pincel(pincelRadio, function (indices) { alPintarPincel(piezas[idx], indices); });
      }
    });
    panelPincel.appendChild(rango);

    var aplicar = document.createElement('button');
    aplicar.type = 'button';
    aplicar.className = 'btn btn--primary btn--sm';
    aplicar.textContent = 'Aplicar corte';
    aplicar.addEventListener('click', function () {
      var idx = piezaVisible();
      if (idx < 0) return;
      var p = piezas[idx];
      if (!p.pincel || !p.pincel.some(function (e) { return e; })) return;
      p.pincelListo = true;
      p.pincelVersion = (p.pincelVersion || 0) + 1;
      visorModo = 'ver';
      refrescar();
    });
    panelPincel.appendChild(aplicar);
  }

  function alPintarPincel(p, indices) {
    if (!p.malla) return;
    var nTri = Math.floor(p.malla.length / 9);
    if (!p.pincel) p.pincel = new Uint8Array(nTri);
    var nuevos = [], i, t;
    for (i = 0; i < indices.length; i++) {
      t = indices[i];
      if (t >= nTri || p.pincel[t] === pincelSeccion) continue;
      p.pincel[t] = pincelSeccion;
      nuevos.push(t);
    }
    if (!nuevos.length) return;
    if (pincelSeccion === 0) {
      /* borrar exige redibujar todas las marcas */
      if (visorCtrl) { visorCtrl.desmarcar(); repintarMarcas(p); }
    } else if (visorCtrl) {
      visorCtrl.marcar(nuevos, SECCIONES_PINCEL[pincelSeccion - 1].color);
    }
  }

  function repintarMarcas(p) {
    if (!visorCtrl || !p.pincel) return;
    visorCtrl.desmarcar();
    for (var sec = 1; sec <= SECCIONES_PINCEL.length; sec++) {
      var lista = [];
      for (var t = 0; t < p.pincel.length; t++) {
        if (p.pincel[t] === sec) lista.push(t);
      }
      if (lista.length) visorCtrl.marcar(lista, SECCIONES_PINCEL[sec - 1].color);
    }
  }

  /* ------------------------------------------------------- archivos --- */

  function agregar(files) {
    Array.prototype.forEach.call(files, function (file) {
      var ext = (file.name.split('.').pop() || '').toLowerCase();
      if (ext === 'sldprt' || ext === 'sldasm') {
        piezas.push({ nombre: file.name, error: 'Este formato no se puede medir aquí. Expórtalo como STL, 3MF o STEP, o mándanoslo por WhatsApp y lo cotizamos.', cantidad: 1 });
        render(); return;
      }
      if (ext === 'stp') ext = 'step';
      if (ext !== 'stl' && ext !== '3mf' && ext !== '3dm' && ext !== 'step') {
        piezas.push({ nombre: file.name, error: 'Formato no soportado. Solo STL, 3MF, STEP o 3DM (Rhino).', cantidad: 1 });
        render(); return;
      }
      // El File se conserva tal cual: si el cliente paga, es lo que se sube.
      var pieza = { nombre: file.name, archivo: file, cargando: true, cantidad: 1 };
      piezas.push(pieza); render();

      var reader = new FileReader();
      reader.onload = function () {
        Promise.resolve()
          .then(function () {
            if (ext === 'stl') {
              var tri = parseSTL(reader.result);
              return { volumenMm3: volumenDeMalla(tri), caja: cajaDeMalla(tri), malla: tri };
            }
            if (ext === '3dm') return parse3DM(reader.result);
            if (ext === 'step') return parseSTEP(reader.result);
            return parse3MF(reader.result);
          })
          .then(function (r) {
            pieza.cargando = false;
            pieza.volumenCm3 = r.volumenMm3 / 1000;
            pieza.caja = r.caja;
            pieza.malla = r.malla;
            pieza.partes = r.partes || null;
            pieza.placas = r.placas || 0;
            pieza.gramosSlicer = r.gramosSlicer || 0;
            pieza.horasSlicer = r.horasSlicer || 0;
            pieza.areaMm2 = r.malla ? areaDeMalla(r.malla) : 0;
            pieza.coloresUsados = coloresDistintos(r.partes);
            pieza.tamanoNatural = Math.max(r.caja[0], r.caja[1], r.caja[2]);
            pieza.tamanoDeseado = Math.round(pieza.tamanoNatural) || 1;
            /* Un modelo de más de 5 m (un .3dm de arquitectura en metros, un
               STL en otra unidad) no se imprime a tamaño real: cortarlo así
               serían miles de secciones y la página se congela. Arranca a
               escala de maqueta y se le pide al cliente el tamaño que quiere. */
            if (pieza.tamanoDeseado > CONFIG.tamanoMaxMm) {
              pieza.tamanoDeseado = 250;
              pieza.aviso = 'El modelo mide ' + (pieza.tamanoNatural / 1000).toFixed(0)
                + ' m: lo pusimos a 25 cm, escribe el tamaño que quieres';
            }
            if (!(pieza.volumenCm3 > 0)) throw new Error('El modelo no tiene volumen medible.');
            render();
          })
          .catch(function (err) {
            pieza.cargando = false;
            pieza.error = err.message || 'No se pudo leer el archivo.';
            render();
          });
      };
      reader.onerror = function () {
        pieza.cargando = false; pieza.error = 'No se pudo leer el archivo.'; render();
      };
      reader.readAsArrayBuffer(file);
    });
  }

  /* ------------------------------------------------------ renderizado ---

     render() reconstruye las filas (agregar/quitar archivos); refrescar()
     solo recalcula números y textos sin tocar los inputs, para que el
     usuario no pierda el foco mientras teclea un tamaño o una cantidad.  */

  var timerCorte = null;

  function control(etiqueta, inp) {
    var lab = document.createElement('label');
    lab.className = 'filerow__ctl';
    var sp = document.createElement('span');
    sp.textContent = etiqueta;
    lab.appendChild(sp); lab.appendChild(inp);
    return lab;
  }

  function render() {
    lista.innerHTML = '';
    vacio.classList.toggle('is-hidden', piezas.length > 0);
    resumen.classList.toggle('is-hidden', piezas.length === 0);
    /* Con piezas cargadas la zona de subida se encoge para que el estimado
       quede a la vista sin hacer scroll. */
    zona.classList.toggle('dropzone--compacta', piezas.length > 0);

    piezas.forEach(function (p, idx) {
      var row = document.createElement('div');
      row.className = 'filerow' + (p.error ? ' filerow--error' : '');
      p._rowEl = row;

      var left = document.createElement('div');
      left.innerHTML = '<div class="filerow__name"></div><div class="filerow__meta"></div>';
      left.querySelector('.filerow__name').textContent = p.nombre;
      p._metaEl = left.querySelector('.filerow__meta');

      /* Optimización de color: solo aparece cuando el modelo trae más de
         un color y por lo tanto hay algo que separar. */
      if (!p.error && !p.cargando && p.coloresUsados > 1) {
        var opc = document.createElement('label');
        opc.className = 'filerow__color';
        var chk = document.createElement('input');
        chk.type = 'checkbox';
        chk.checked = !!p.porColor;
        chk.addEventListener('change', function () {
          p.porColor = chk.checked;
          refrescar();
        });
        opc.appendChild(chk);
        opc.appendChild(document.createTextNode(
          ' Imprimir por colores y pegar — sin purga del AMS'));
        left.appendChild(opc);
      }

      var right = document.createElement('div');
      right.className = 'filerow__right';

      if (!p.error && !p.cargando) {
        var tam = document.createElement('input');
        tam.type = 'number'; tam.min = '5'; tam.max = String(CONFIG.tamanoMaxMm);
        tam.step = '1'; tam.value = Math.round(p.tamanoDeseado);
        tam.className = 'filerow__qty filerow__tam';
        tam.setAttribute('aria-label', 'Tamaño final de ' + p.nombre + ' en milímetros, lado mayor');
        tam.title = 'Tamaño final de la pieza (mm, lado mayor). Si no cabe en la impresora, se corta en secciones.';
        tam.addEventListener('input', function () {
          var v = parseFloat(tam.value);
          if (isFinite(v) && v > 0) {
            p.tamanoDeseado = Math.min(Math.max(v, 5), CONFIG.tamanoMaxMm);
            p.aviso = null;
          }
          clearTimeout(timerCorte);
          timerCorte = setTimeout(refrescar, 160);   // cortar la malla cuesta
        });
        tam.addEventListener('change', function () {
          tam.value = Math.round(p.tamanoDeseado);
          refrescar();
        });

        var qty = document.createElement('input');
        qty.type = 'number'; qty.min = '1'; qty.value = p.cantidad;
        qty.className = 'filerow__qty';
        qty.setAttribute('aria-label', 'Cantidad de ' + p.nombre);
        qty.addEventListener('input', function () {
          p.cantidad = Math.max(1, parseInt(qty.value, 10) || 1); refrescar();
        });

        var price = document.createElement('span');
        price.className = 'filerow__price';
        p._priceEl = price;

        right.appendChild(control('mm', tam));
        right.appendChild(control('pzas', qty));
        right.appendChild(price);
      } else {
        p._priceEl = null;
      }

      var del = document.createElement('button');
      del.type = 'button'; del.className = 'filerow__remove';
      del.setAttribute('aria-label', 'Quitar ' + p.nombre);
      del.textContent = '×';
      del.addEventListener('click', function () {
        piezas.splice(idx, 1);
        if (visorSel === idx) visorSel = -1;
        else if (visorSel > idx) visorSel--;
        render();
      });
      right.appendChild(del);

      row.appendChild(left); row.appendChild(right);
      row.addEventListener('click', function (e) {
        if (e.target.closest('input, button, a')) return;
        if (!p.malla) return;
        visorSel = idx;
        actualizarVisor();
      });
      lista.appendChild(row);
    });

    refrescar();
  }

  /* La cotización de UNA pieza al tamaño pedido: escala, corte o regiones
     por color, y el resultado de cotizar(). La usan la lista, el mensaje de
     WhatsApp y el pedido que se paga, para que los tres digan lo mismo. */
  function cotizacionDe(p, mat, relleno) {
    var s = escalaDe(p);
    var volE = p.volumenCm3 * s * s * s;
    var cajaE = [p.caja[0] * s, p.caja[1] * s, p.caja[2] * s];
    var corte = corteDe(p, s);
    var regiones = (!corte && p.porColor) ? regionesPorColor(p) : null;
    var q;
    if (regiones) {
      var cajasReg = regiones.map(function (g) {
        return [(g.max[0] - g.min[0]) * s, (g.max[1] - g.min[1]) * s,
                (g.max[2] - g.min[2]) * s];
      });
      q = cotizar(volE, mat, relleno, p.cantidad, cajaE, null,
                  cajasReg, p.placas, (p.areaMm2 || 0) * s * s,
                  1, null, regiones.length, p._grande);
    } else {
      q = cotizar(volE, mat, relleno, p.cantidad, cajaE, corte,
                  cajasEscaladas(p, s), p.placas,
                  (p.areaMm2 || 0) * s * s, p.coloresUsados || 1,
                  medidoDe(p, s, corte), 0, p._grande);
    }
    return { s: s, volE: volE, cajaE: cajaE, corte: corte, regiones: regiones, q: q };
  }

  /* Figuras grandes con relleno: casi siempre conviene imprimirlas huecas
     (solo paredes, con soporte donde cuelga). Se le enseña al cliente
     cuánto queda así y se cambia con un clic. */
  var recoEl = null;
  function ponerRecomendacion(mat, relleno, total) {
    if (!detalle) return;
    var grandes = piezas.filter(function (p) {
      return !p.cargando && !p.error && p._metaEl && p._grande;
    });
    if (!recoEl) {
      recoEl = document.createElement('div');
      recoEl.className = 'quote-total__label';
      recoEl.style.cssText = 'margin-top:10px;max-width:46ch;line-height:1.45;text-transform:none;letter-spacing:0';
      detalle.parentNode.appendChild(recoEl);
    }
    if (!grandes.length || !(relleno > 0)) { recoEl.hidden = true; return; }
    var hueco = 0;
    piezas.forEach(function (p) {
      if (!p._metaEl || p.cargando || p.error) return;
      hueco += cotizacionDe(p, mat, 0).q.total;
    });
    if (!(hueco < total)) { recoEl.hidden = true; return; }
    recoEl.hidden = false;
    recoEl.textContent = '';
    recoEl.appendChild(document.createTextNode(
      'Recomendado para figuras grandes: hueca, solo paredes y soporte donde hace falta. '
      + 'Queda en ' + fmt(hueco) + ' en vez de ' + fmt(total) + '. '));
    var b = document.createElement('button');
    b.type = 'button';
    b.textContent = 'Usar hueca';
    b.style.cssText = 'background:none;border:1px solid currentColor;border-radius:6px;'
      + 'color:inherit;padding:2px 10px;margin-top:4px;cursor:pointer;font:inherit';
    b.addEventListener('click', function () {
      selRell.value = '0';
      selRell.dispatchEvent(new Event('change', { bubbles: true }));
    });
    recoEl.appendChild(b);
  }

  function refrescar() {
    var relleno = parseFloat(selRell.value);
    var mat = selMat.value;
    var total = 0, gramosTot = 0, horasTot = 0, listas = 0, noCabe = false;

    piezas.forEach(function (p) {
      if (!p._metaEl) return;
      if (p.cargando) { p._metaEl.textContent = 'Leyendo el modelo…'; return; }
      if (p.error)    { p._metaEl.textContent = p.error; return; }

      var c = cotizacionDe(p, mat, relleno);
      var s = c.s, volE = c.volE, cajaE = c.cajaE, corte = c.corte,
          regiones = c.regiones, q = c.q;

      var dims = cajaE.map(function (v) { return Math.round(v); }).join(' × ');
      var nPartes = p.partes ? p.partes.length : 1;

      var meta = '';
      if (nPartes > 1) meta += nPartes + ' piezas · ';
      meta += volE.toFixed(1) + ' cm³ · ' + fmtPeso(q.gramos);
      if (q.delLaminador) meta += ' y ' + q.horas.toFixed(1) + ' h según tu laminador · ';
      else {
        if (regiones) meta += ' (por colores, sin purga)';
        else if (p.coloresUsados > 1) meta += ' (' + p.coloresUsados + ' colores, con purga)';
        meta += ' · ' + q.horas.toFixed(1) + ' h · ';
      }
      meta += (nPartes > 1 ? 'la mayor ' : '') + dims + ' mm';
      if (s !== 1) meta += s < 0.1 ? ' (escala 1:' + Math.round(1 / s).toLocaleString('es-MX') + ')'
                               : ' (escala ×' + (s >= 10 ? s.toFixed(1) : s.toFixed(2)) + ')';
      meta += q.grande ? ' · impresora de formato grande (80 × 80 × 100 cm)'
                       : ' · impresora Bambu Lab (25.6 cm)';

      if (corte) {
        meta += ' · se corta en ' + q.secciones + ' secciones para armar, acomodadas en '
             + q.camas + (q.camas === 1 ? ' cama' : ' camas');
        if (q.soporteG >= 1) meta += ' · soportes ~' + fmtPeso(q.soporteG);
      } else if (regiones) {
        meta += ' · ' + q.secciones + ' piezas por color, se pegan · '
             + q.camas + (q.camas === 1 ? ' cama' : ' camas');
      } else if (nPartes > 1) {
        meta += ' · ' + q.camas + (q.camas === 1 ? ' cama' : ' camas');
      } else if (q.porCama === 0) {
        meta += ' · ⚠ no cabe en la cama de ' + maquina(q.grande).camaMm + ' mm';
        noCabe = true;
      } else if (p.cantidad > 1) {
        meta += ' · caben ' + q.porCama + ' por cama, van ' + q.camas
              + (q.camas === 1 ? ' cama' : ' camas');
      }

      if (p.aviso) meta = '⚠ ' + p.aviso + ' · ' + meta;
      p._metaEl.textContent = meta;
      if (p._priceEl) p._priceEl.textContent = fmt(q.total);

      total += q.total; gramosTot += q.gramos * p.cantidad;
      horasTot += q.horas * p.cantidad; listas++;
    });

    totalEl.textContent = listas ? fmt(total) : '—';
    detalle.textContent = listas
      ? listas + (listas === 1 ? ' modelo' : ' modelos') + ' · '
        + fmtPeso(gramosTot) + ' de ' + CONFIG.materiales[mat].nombre
        + ' · ~' + horasTot.toFixed(1) + ' h de impresión'
      : 'Agrega un modelo para ver el estimado.';
    ponerRecomendacion(mat, relleno, total);

    btnMail.href = 'https://wa.me/' + WHATSAPP + '?text='
      + encodeURIComponent(mensajeWhatsApp(mat, relleno, total));

    if (btnPagar) {
      btnPagar.disabled = !listas || noCabe;
      btnPagar.title = noCabe
        ? 'Hay una pieza que no cabe en la impresora ni cortada: ajusta su tamaño o pídela por WhatsApp.'
        : '';
    }
    if (btnCotizar) {
      btnCotizar.disabled = !listas || noCabe;
      btnCotizar.title = btnPagar ? btnPagar.title : '';
    }

    actualizarVisor();
  }

  /* WhatsApp solo permite prellenar TEXTO: no existe forma de adjuntar un
     archivo desde un enlace wa.me. Además el modelo nunca sale del navegador
     del cliente, así que tampoco hay una URL que mandar. Por eso el mensaje
     nombra los archivos y le pide al cliente que los adjunte en el chat.

     Los archivos que la página no pudo leer (STEP, SolidWorks…) no tienen
     estimado, pero igual se nombran para que el taller sepa que vienen. Si
     no se leyó ninguno, el mensaje va sin lista ni estimado: un «$0 MXN»
     confunde al cliente y al taller.                                      */
  function mensajeWhatsApp(mat, relleno, total) {
    var sinLeer = piezas.filter(function (p) { return p.error; })
                        .map(function (p) { return p.nombre; });
    var leidas = piezas.filter(function (p) { return !p.error && !p.cargando; });
    if (!leidas.length) {
      return sinLeer.length
        ? 'Hola, quiero cotizar una impresión 3D. Enseguida te mando por aquí: '
          + sinLeer.join(', ') + '.'
        : 'Hola, quiero cotizar una impresión 3D. Enseguida te mando el archivo por aquí.';
    }

    var l = ['Hola, quiero cotizar estas piezas:', ''];
    var n = 0;
    piezas.forEach(function (p) {
      if (p.error || p.cargando) return;
      n++;
      var c = cotizacionDe(p, mat, relleno);
      var s = c.s, volE = c.volE, cajaE = c.cajaE, corte = c.corte,
          regiones = c.regiones, q = c.q;
      var linea = '• ' + p.nombre + ' · ' + p.cantidad + ' pza · '
                + Math.round(Math.max(cajaE[0], cajaE[1], cajaE[2])) + ' mm · '
                + volE.toFixed(1) + ' cm³ · ' + fmtPeso(q.gramos);
      if (q.delLaminador) linea += ' (dato del laminador)';
      if (regiones) linea += ' · ' + q.secciones + ' piezas por color, pegadas';
      else if (p.coloresUsados > 1) linea += ' · ' + p.coloresUsados + ' colores';
      if (corte) linea += ' · en ' + q.secciones + ' secciones para armar';
      if (q.grande) linea += ' · formato grande';
      l.push(linea);
    });
    if (sinLeer.length) {
      l.push('', sinLeer.length === 1 ? 'Sin estimado (el sitio no pudo leerlo):'
                                      : 'Sin estimado (el sitio no pudo leerlos):');
      sinLeer.forEach(function (nombre) { l.push('• ' + nombre); });
      n += sinLeer.length;
    }
    l.push('', 'Material: ' + CONFIG.materiales[mat].nombre,
           'Relleno: ' + (relleno === 0 ? '0% (hueca, solo paredes)' : Math.round(relleno * 100) + '%'),
           'Estimado del sitio: ' + fmt(total), '',
           n === 1 ? 'Enseguida te mando el archivo por aquí.'
                   : 'Enseguida te mando los archivos por aquí.');
    return l.join('\n');
  }

  /* --------------------------------------------------------- pagar ---

     "Pagar ahora" abre el diálogo de contacto y entrega. Al enviarlo, los
     archivos originales (los File que soltó el usuario) viajan en un
     multipart junto con la cotización tal como la vio, y el worker responde
     con el link de Mercado Pago. Es el ÚNICO momento en que un archivo sale
     del navegador; el resto de la página sigue sin tocar la red.

     "Solicitar cotización" usa el mismo diálogo y el mismo multipart, pero
     va a POST /cotizacion: no hay cobro, al taller le llegan los archivos por
     correo y en su panel, y desde ahí le manda al cliente el precio final
     con un link de pago.                                                  */

  var btnPagar = $('#pagar');
  var btnCotizar = $('#cotizar');
  var modo = 'pagar';           // 'pagar' | 'cotizar': qué botón abrió el diálogo
  var TEXTOS = {
    pagar: {
      titulo: 'Pagar la impresión',
      intro: 'Tus archivos se suben con el pedido y pasas a Mercado Pago para el cobro seguro. '
           + 'Pagas el estimado; si al revisar los archivos cambia, te avisamos antes de imprimir.',
      boton: 'Continuar al pago',
      subiendo: 'Subiendo tus archivos…'
    },
    cotizar: {
      titulo: 'Solicitar cotización',
      intro: 'Tus archivos nos llegan con tus datos. Los revisamos y te mandamos el precio final '
           + 'con un link de pago, por correo o WhatsApp. No pagas nada todavía.',
      boton: 'Enviar solicitud',
      subiendo: 'Enviando tus archivos…'
    }
  };
  var dialogo  = document.querySelector('[data-impresion]');
  var formPago = dialogo && dialogo.querySelector('[data-impresion-form]');
  var DATOS_LS = 'emisha-datos-envio-v1';   // los mismos que recuerda la tienda
  var CAMPOS   = ['nombre', 'email', 'telefono', 'calle', 'colonia', 'cp',
                  'ciudad', 'estado', 'referencias'];
  var MAX_MB_ARCHIVO = 40, MAX_MB_PEDIDO = 60;   // los topes del worker
  var URL_MP = /^https:\/\/([a-z0-9-]+\.)*mercadopago\.com(\.mx)?\//;
  var pedidoActual = null;
  /* Envío: el cliente elige FedEx o DHL con la tarifa real de Skydropx + 15 %
     (POST /impresion/cotizar-envio). El worker guarda lo cotizado y cobra
     eso; aquí solo se enseña. La guía la compra el taller. */
  var envioCot = null;          // { llave, cotizacion_id, opciones: [...] }
  var envioElegida = null;      // id de la tarifa elegida
  var envioLlave = '';          // dirección + piezas de la última cotización pedida
  var envioTimer = null;

  function piezasListas() {
    return piezas.filter(function (p) {
      return !p.error && !p.cargando && p.archivo && p.volumenCm3 > 0;
    });
  }

  /* Foto fija de la cotización: lo que ve el cliente es lo que se cobra.
     Cada pieza lleva lo que midió el navegador para que el taller lo coteje
     contra el archivo antes de imprimir. */
  function armarPedido() {
    var mat = selMat.value, relleno = parseFloat(selRell.value);
    var lista = [], subtotal = 0, bytes = 0;
    piezasListas().forEach(function (p) {
      var c = cotizacionDe(p, mat, relleno);
      var unit = Math.round(c.q.unitario * 100);
      var notas = [];
      if (c.q.delLaminador) notas.push('gramos y tiempo según el laminador del cliente');
      if (c.corte) notas.push('se corta en ' + c.q.secciones + ' secciones para armar');
      else if (c.regiones) notas.push(c.q.secciones + ' piezas por color, se pegan');
      if (p.partes && p.partes.length > 1) notas.push(p.partes.length + ' partes en el archivo');
      bytes += p.archivo.size;
      subtotal += unit * p.cantidad;
      lista.push({
        archivo: p.archivo,
        datos: {
          nombre: p.nombre, cantidad: p.cantidad,
          unitario_centavos: unit, total_centavos: unit * p.cantidad,
          volumen_cm3: +c.volE.toFixed(2),
          gramos: +c.q.gramos.toFixed(1),
          horas: +c.q.horas.toFixed(2),
          tamano_mm: Math.round(Math.max(c.cajaE[0], c.cajaE[1], c.cajaE[2])),
          // Las tres medidas: con ellas se arma la caja para cotizar el envío.
          medidas_mm: [+c.cajaE[0].toFixed(1), +c.cajaE[1].toFixed(1), +c.cajaE[2].toFixed(1)],
          escala: +c.s.toFixed(3),
          secciones: c.q.secciones,
          colores: c.regiones ? 1 : (p.coloresUsados || 1),
          nota: notas.join(' · ') || null
        }
      });
    });
    return { material: mat, relleno_pct: Math.round(relleno * 100),
             piezas: lista, subtotal: subtotal, bytes: bytes };
  }

  function opcionElegida() {
    if (!envioCot || !envioElegida) return null;
    for (var i = 0; i < envioCot.opciones.length; i++) {
      if (envioCot.opciones[i].id === envioElegida) return envioCot.opciones[i];
    }
    return null;
  }

  function lugarEnvio() {
    var e = formPago.elements;
    return { cp: e.cp.value.trim(), colonia: e.colonia.value.trim(),
             ciudad: e.ciudad.value.trim(), estado: e.estado.value.trim() };
  }

  function estadoEnvio(t) {
    dialogo.querySelector('[data-envio-estado]').textContent = t || '';
    dialogo.querySelector('[data-envio-estado]').hidden = !t;
  }

  function pintarOpciones() {
    var lista = dialogo.querySelector('[data-envio-lista]');
    lista.innerHTML = '';
    if (!envioCot) return;
    envioCot.opciones.forEach(function (o) {
      var l = document.createElement('label');
      l.className = 'checkout__radio';
      var r = document.createElement('input');
      r.type = 'radio'; r.name = 'paqueteria'; r.value = o.id;
      r.checked = o.id === envioElegida;
      r.addEventListener('change', function () { envioElegida = o.id; pintarResumen(); });
      var sp = document.createElement('span');
      sp.textContent = o.paqueteria + ' · ' + fmt(o.centavos / 100);
      var sm = document.createElement('small');
      sm.textContent = (o.servicio || '') + (o.dias ? ' · llega en ~' + o.dias + (o.dias === 1 ? ' día hábil' : ' días hábiles') + ' después de enviarlo' : '');
      sp.appendChild(sm);
      l.appendChild(r); l.appendChild(sp);
      lista.appendChild(l);
    });
  }

  /* Cotiza en cuanto la dirección alcanza (CP, colonia, ciudad, estado);
     cambiar cualquiera de esos o las piezas vuelve a cotizar. */
  function cotizarEnvio() {
    clearTimeout(envioTimer);
    if (!pedidoActual || formPago.elements.entrega.value !== 'envio') return;
    var lugar = lugarEnvio();
    var piezasEnv = pedidoActual.piezas.map(function (x) {
      return { medidas_mm: x.datos.medidas_mm, gramos: x.datos.gramos, cantidad: x.datos.cantidad };
    });
    var llave = JSON.stringify([lugar, piezasEnv]);
    if (!/^[0-9]{5}$/.test(lugar.cp) || !lugar.colonia || !lugar.ciudad || !lugar.estado) {
      envioCot = null; envioElegida = null; envioLlave = '';
      pintarOpciones();
      estadoEnvio('Llena tu dirección para ver el precio de FedEx y DHL.');
      pintarResumen();
      return;
    }
    if (llave === envioLlave) return;
    envioTimer = setTimeout(function () {
      envioLlave = llave;
      envioCot = null; envioElegida = null;
      pintarOpciones();
      estadoEnvio('Cotizando con FedEx y DHL…');
      pintarResumen();
      fetch(API + '/impresion/cotizar-envio', opciones(ESPERA_JSON_MS * 2, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ direccion: lugar, piezas: piezasEnv })
      }))
        .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, datos: j }; }); })
        .then(function (r) {
          if (llave !== envioLlave) return;   // ya cambió la dirección
          if (!r.ok || !r.datos.opciones || !r.datos.opciones.length) {
            envioLlave = '';
            estadoEnvio((r.datos && r.datos.error) || 'No pudimos cotizar el envío. Inténtalo de nuevo.');
            return;
          }
          envioCot = { cotizacion_id: r.datos.cotizacion_id, opciones: r.datos.opciones };
          envioElegida = r.datos.opciones[0].id;   // la más barata
          estadoEnvio('');
          pintarOpciones();
          pintarResumen();
        })
        .catch(function () {
          if (llave !== envioLlave) return;
          envioLlave = '';
          estadoEnvio('No pudimos cotizar el envío. Revisa tu conexión e inténtalo de nuevo.');
        });
    }, 500);
  }

  function avisar(texto) {
    var el = dialogo.querySelector('[data-impresion-aviso]');
    el.textContent = texto || '';
    el.hidden = !texto;
  }

  function pintarResumen() {
    if (!pedidoActual) return;
    var esEnvio = formPago.elements.entrega.value === 'envio';
    var n = 0;
    pedidoActual.piezas.forEach(function (x) { n += x.datos.cantidad; });
    var m = pedidoActual.piezas.length;
    /* Sin paquetería elegida no inventamos un cero: se dice qué falta. */
    var op = esEnvio ? opcionElegida() : null;
    var envio = esEnvio ? (op ? op.centavos : null) : 0;
    var html = '<div><span>' + n + (n === 1 ? ' pieza' : ' piezas') + ' · '
      + m + (m === 1 ? ' modelo' : ' modelos') + '</span><span>'
      + fmt(pedidoActual.subtotal / 100) + '</span></div>';
    if (esEnvio) {
      html += '<div><span>Envío</span><span>'
        + (envio === null ? (modo === 'cotizar' ? 'Va en la cotización' : 'Elige FedEx o DHL')
                          : op.paqueteria + ' · ' + fmt(envio / 100))
        + '</span></div>';
    }
    html += '<div class="checkout__total"><span>' + (modo === 'cotizar' ? 'Estimado' : 'Total') + '</span><span>'
      + fmt((pedidoActual.subtotal + (envio || 0)) / 100)
      + (envio === null ? ' + envío' : '') + '</span></div>';
    dialogo.querySelector('[data-impresion-resumen]').innerHTML = html;
  }

  /* Los campos de dirección solo existen (y solo son obligatorios) con
     envío a domicilio: un campo obligatorio oculto no se puede enfocar y
     el navegador se niega a enviar el formulario sin decir nada. */
  function mostrarEnvio() {
    var esEnvio = formPago.elements.entrega.value === 'envio';
    Array.prototype.forEach.call(dialogo.querySelectorAll('[data-envio-campo]'), function (el) {
      el.hidden = !esEnvio;
      var input = el.querySelector('input');
      if (input && input.name !== 'referencias') input.required = esEnvio;
      // Apagado mientras está oculto: un CP a medias («0310») fallaba su
      // pattern al regresar a «Recoger» y el botón no hacía nada.
      if (input) input.disabled = !esEnvio;
    });
    dialogo.querySelector('[data-envio-opciones]').hidden = !esEnvio;
    if (esEnvio) cotizarEnvio();
    pintarResumen();
  }


  // Lo que el snippet del <head> guardó del primer toque (referrer, utm_*,
  // página de aterrizaje). Si no hay nada, no se manda nada.
  function origenWeb() {
    try { return JSON.parse(localStorage.getItem('emisha-origen-v1')) || undefined; } catch (e) { return undefined; }
  }

  function prellenar() {
    try {
      var d = JSON.parse(localStorage.getItem(DATOS_LS));
      if (!d) return;
      CAMPOS.forEach(function (k) {
        var campo = formPago.elements[k];
        if (campo && !campo.value && d[k]) campo.value = d[k];
      });
    } catch (e) { /* datos corruptos: el formulario queda vacío */ }
  }

  function leerFormulario() {
    var d = {};
    CAMPOS.forEach(function (k) {
      d[k] = (formPago.elements[k] ? formPago.elements[k].value : '').trim();
    });
    try { localStorage.setItem(DATOS_LS, JSON.stringify(d)); } catch (e) {}
    // «¿Cómo nos encontraste?» se manda pero NO se recuerda (ver tienda.js).
    d.referencia = formPago.elements.referencia ? formPago.elements.referencia.value : '';
    d.referencia_detalle = formPago.elements.referencia_detalle ? formPago.elements.referencia_detalle.value.trim() : '';
    d.acepta_marketing = !!(formPago.elements.acepta_marketing && formPago.elements.acepta_marketing.checked);
    return d;
  }

  function restaurarBoton() {
    var confirmar = dialogo.querySelector('[data-confirmar]');
    confirmar.disabled = false;
    confirmar.textContent = TEXTOS[modo].boton;
  }

  function abrirPago(m) {
    var pedido = armarPedido();
    if (!pedido.piezas.length) return;
    pedidoActual = pedido;
    modo = m === 'cotizar' ? 'cotizar' : 'pagar';
    dialogo.querySelector('[data-impresion-titulo]').textContent = TEXTOS[modo].titulo;
    dialogo.querySelector('[data-impresion-intro]').textContent = TEXTOS[modo].intro;
    // El comentario (color, para cuándo) va en los dos modos: al pagar
    // directo el pedido llegaba al taller sin color.
    dialogo.querySelector('[data-cotizar-campo]').hidden = false;
    formPago.hidden = false;
    dialogo.querySelector('[data-impresion-listo]').hidden = true;
    avisar('');
    restaurarBoton();
    var grande = pedido.piezas.filter(function (x) { return x.archivo.size > MAX_MB_ARCHIVO * 1048576; });
    if (grande.length) {
      avisar(grande[0].archivo.name + ' pesa más de ' + MAX_MB_ARCHIVO + ' MB. Para archivos así de grandes escríbenos por WhatsApp.');
      dialogo.querySelector('[data-confirmar]').disabled = true;
    } else if (pedido.bytes > MAX_MB_PEDIDO * 1048576) {
      avisar('Los archivos juntos pesan más de ' + MAX_MB_PEDIDO + ' MB. Divide el pedido o pídelo por WhatsApp.');
      dialogo.querySelector('[data-confirmar]').disabled = true;
    }
    prellenar();
    mostrarEnvio();
    if (dialogo.showModal) dialogo.showModal();
    else dialogo.setAttribute('open', '');
  }

  function cerrarPago() {
    if (dialogo.close) dialogo.close();
    else dialogo.removeAttribute('open');
  }

  function enviarPedido() {
    if (!pedidoActual) return;
    var d = leerFormulario();
    var entrega = formPago.elements.entrega.value;
    var op = entrega === 'envio' ? opcionElegida() : null;
    if (entrega === 'envio' && !op && modo !== 'cotizar') {
      avisar('Elige la paquetería del envío (FedEx o DHL). Si no aparece, revisa tu dirección.');
      return;
    }
    var fd = new FormData();
    fd.append('datos', JSON.stringify({
      comprador: { nombre: d.nombre, email: d.email, telefono: d.telefono,
                   referencia: d.referencia, referencia_detalle: d.referencia_detalle,
                   acepta_marketing: d.acepta_marketing },
      origen_web: origenWeb(),
      entrega: entrega,
      envio: entrega === 'envio' ? {
        calle: d.calle, colonia: d.colonia, cp: d.cp,
        ciudad: d.ciudad, estado: d.estado, referencias: d.referencias
      } : null,
      envio_cotizacion: op ? { cotizacion_id: envioCot.cotizacion_id, tarifa_id: op.id } : undefined,
      material: pedidoActual.material,
      relleno_pct: pedidoActual.relleno_pct,
      subtotal_centavos: pedidoActual.subtotal,
      comentario: formPago.elements.comentario
        ? formPago.elements.comentario.value.trim() : undefined,
      piezas: pedidoActual.piezas.map(function (x) { return x.datos; })
    }));
    // Mismo orden que datos.piezas: el worker los empareja por posición.
    pedidoActual.piezas.forEach(function (x) { fd.append('archivo', x.archivo, x.archivo.name); });

    var confirmar = dialogo.querySelector('[data-confirmar]');
    confirmar.disabled = true;
    confirmar.textContent = TEXTOS[modo].subiendo;
    avisar('');
    var esCotizar = modo === 'cotizar';

    fetch(API + (esCotizar ? '/cotizacion' : '/impresion'),
          opciones(ESPERA_SUBIDA_MS, { method: 'POST', body: fd }))
      .then(function (r) { return r.json().then(function (j) { return { status: r.status, datos: j }; }); })
      .then(function (r) {
        if (esCotizar && r.status === 201 && r.datos.pedido_id) {
          if (formPago.elements.comentario) formPago.elements.comentario.value = '';
          dialogo.querySelector('[data-listo-texto]').textContent =
            'Revisamos ' + (pedidoActual.piezas.length === 1 ? 'tu modelo' : 'tus modelos')
            + ' y te mandamos el precio final con un link de pago a ' + d.email
            + ' o por WhatsApp. Te llega también un correo con el resumen. Folio: '
            + String(r.datos.pedido_id).slice(0, 8).toUpperCase() + '.';
          formPago.hidden = true;
          dialogo.querySelector('[data-impresion-listo]').hidden = false;
          return;
        }
        if (r.status === 201 && r.datos.url_pago && !URL_MP.test(String(r.datos.url_pago))) {
          // Un worker comprometido o un proxy no deben poder mandar al cliente
          // a pagar en otra parte.
          restaurarBoton();
          avisar('El enlace de pago que recibimos no es de Mercado Pago, así que no lo abrimos. Escríbenos por WhatsApp y te mandamos el link correcto.');
          return;
        }
        if (r.status === 201 && r.datos.url_pago) {
          // Recordar el folio para la página de gracias (MP a veces regresa
          // sin query params si el cliente cierra a medias).
          try { localStorage.setItem('emisha-ultimo-pedido', r.datos.pedido_id); } catch (e) {}
          confirmar.textContent = 'Abriendo Mercado Pago…';
          window.location.href = r.datos.url_pago;
          return;
        }
        restaurarBoton();
        if (r.status === 503) {
          avisar(esCotizar
            ? 'No pudimos recibir tu solicitud en este momento. Mándanos tus archivos por WhatsApp.'
            : 'El pago en línea no está disponible en este momento. Pide tu cotización por WhatsApp y te mandamos un link de pago.');
        } else {
          avisar((r.datos && r.datos.error) || (esCotizar
            ? 'No se pudo enviar la solicitud. Inténtalo de nuevo.'
            : 'No se pudo iniciar el pago. Inténtalo de nuevo.'));
        }
      })
      .catch(function (err) {
        restaurarBoton();
        avisar(err && err.name === 'TimeoutError'
          ? 'La subida tardó demasiado y la cortamos. Inténtalo de nuevo con mejor conexión, o mándanos tus archivos por WhatsApp.'
          : 'No pudimos subir los archivos. Revisa tu conexión (o que el archivo siga en su lugar) e inténtalo de nuevo, o mándanoslos por WhatsApp.');
      });
  }

  /* Código postal → ciudad, estado y lista de colonias (SEPOMEX en el
     worker). La colonia es un input con datalist: una sola se llena sola,
     varias se ofrecen, y siempre se puede escribir otra. */
  var cpEl = formPago && formPago.elements.cp;
  var cpUltimo = '', autollenado = false;

  function decirCp(t) {
    var el = dialogo.querySelector('[data-cp-aviso]');
    el.textContent = t || '';
    el.hidden = !t;
  }

  function buscarCp() {
    var codigo = (cpEl.value || '').trim();
    if (!/^[0-9]{5}$/.test(codigo)) { decirCp(''); return; }
    if (codigo === cpUltimo) return;
    cpUltimo = codigo;
    decirCp('Buscando…');
    fetch(API + '/cp?codigo=' + codigo, conTope(ESPERA_JSON_MS))
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, datos: j }; }); })
      .then(function (r) {
        var lista = $('#im-colonias');
        lista.innerHTML = '';
        if (!r.ok) {
          // Se borra solo lo que pusimos nosotros; lo tecleado a mano se respeta.
          if (autollenado) {
            formPago.elements.ciudad.value = '';
            formPago.elements.estado.value = '';
            autollenado = false;
          }
          decirCp('No encontramos ese código postal. Escribe los datos a mano.');
          return;
        }
        formPago.elements.ciudad.value = r.datos.municipio;
        formPago.elements.estado.value = r.datos.estado;
        autollenado = true;
        var colonias = r.datos.colonias || [];
        colonias.forEach(function (c) {
          var o = document.createElement('option');
          o.value = c;
          lista.appendChild(o);
        });
        var col = formPago.elements.colonia;
        if (colonias.length === 1) col.value = colonias[0];
        else if (colonias.indexOf(col.value) === -1) col.value = '';
        decirCp(r.datos.municipio + ', ' + r.datos.estado
          + (colonias.length > 1 ? ' · elige tu colonia' : ''));
        cotizarEnvio();
      })
      .catch(function () {
        cpUltimo = '';
        decirCp('No pudimos consultar el código postal. Escribe los datos a mano.');
      });
  }

  if (btnPagar && dialogo && formPago) {
    btnPagar.addEventListener('click', function () { abrirPago('pagar'); });
    if (btnCotizar) btnCotizar.addEventListener('click', function () { abrirPago('cotizar'); });
    dialogo.querySelector('[data-listo-cerrar]').addEventListener('click', cerrarPago);
    formPago.addEventListener('submit', function (ev) { ev.preventDefault(); enviarPedido(); });
    // «¿Cómo nos encontraste?»: el detalle solo cuando sirve (quién, cuál «otro»).
    formPago.addEventListener('change', function (ev) {
      if (ev.target.name !== 'referencia') return;
      var caja = formPago.querySelector('[data-referencia-detalle]');
      if (caja) caja.hidden = !(ev.target.value === 'otro' || ev.target.value === 'recomendacion');
    });
    dialogo.querySelector('[data-cerrar]').addEventListener('click', cerrarPago);
    Array.prototype.forEach.call(formPago.querySelectorAll('input[name="entrega"]'), function (r) {
      r.addEventListener('change', mostrarEnvio);
    });
    cpEl.addEventListener('input', function () {
      if (/^[0-9]{5}$/.test(cpEl.value.trim())) buscarCp();
    });
    cpEl.addEventListener('blur', buscarCp);
    ['cp', 'colonia', 'ciudad', 'estado'].forEach(function (k) {
      formPago.elements[k].addEventListener('input', cotizarEnvio);
      formPago.elements[k].addEventListener('change', cotizarEnvio);
    });
  }

  render();
})();
