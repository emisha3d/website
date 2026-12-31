/* ==========================================================================
   Emisha — regalos personalizados (/regalos-personalizados/), 2026-12
   Dos modos:
     · Litofanía: foto → recorte → mapa de alturas (delgado = claro, grueso =
       oscuro, 0.8–3.2 mm, con borde) → malla cerrada. Plana, con marco y
       patas, o curva. Siempre PLA blanco.
     · Letrero / llavero: texto (1–2 líneas) con una de tres letras propias
       (assets/fonts/regalos, OFL) → se rasteriza en un canvas → marching
       squares con extrusión → base + letras, dos colores, argolla opcional.
   Todo corre en el navegador; la foto nunca sale de él. Al pagar se arma un
   3MF con la malla y se manda a POST /impresion del worker de checkout con
   el mismo formato que usa el cotizador (multipart: `datos` + `archivo`).
   El precio sale del motor del cotizador (window.__emishaQuote.cotizar):
   litofanía al 100 % de relleno, letreros al 15 %. El worker vuelve a medir
   el 3MF con la misma fórmula, así que el precio cuadra.
   El visor 3D es window.EmishaPreview (preview3d.js).
   ========================================================================== */
(function () {
  'use strict';

  var Q = window.__emishaQuote;
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var WHATSAPP = (Q && Q.whatsapp) || '525575639255';
  var API = (/^(localhost|127\.0\.0\.1)$/.test(location.hostname))
    ? 'http://localhost:8787'
    : 'https://emisha-checkout.matosic-hrvoje.workers.dev';
  var fmt = function (n) { return '$' + Math.round(n).toLocaleString('es-MX') + ' MXN'; };

  /* ================================================== malla indexada === */

  function Malla() { this.p = []; this.t = []; }
  Malla.prototype.v = function (x, y, z) { this.p.push(x, y, z); return this.p.length / 3 - 1; };
  Malla.prototype.tri = function (a, b, c) { this.t.push(a, b, c); };
  Malla.prototype.caja = function (x0, y0, z0, x1, y1, z1) {
    var b = this.p.length / 3, m = this;
    [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0],
     [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]].forEach(function (q) { m.p.push(q[0], q[1], q[2]); });
    // Caras en sentido antihorario visto desde afuera.
    [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [2, 3, 7, 6], [3, 0, 4, 7], [1, 2, 6, 5]].forEach(function (f) {
      m.tri(b + f[0], b + f[1], b + f[2]); m.tri(b + f[0], b + f[2], b + f[3]);
    });
  };

  function sopa(m) {
    var p = m.p, t = m.t, out = new Float64Array(t.length * 3);
    for (var i = 0, o = 0; i < t.length; i++) {
      var k = t[i] * 3;
      out[o++] = p[k]; out[o++] = p[k + 1]; out[o++] = p[k + 2];
    }
    return out;
  }

  /* Volumen (mm³), área (mm²) y caja, con las mismas fórmulas que el
     cotizador y el worker, pero sin armar la sopa de triángulos. */
  function medir(m) {
    var p = m.p, t = m.t, v = 0, a = 0;
    var mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
    for (var i = 0; i < p.length; i += 3) {
      for (var k = 0; k < 3; k++) {
        if (p[i + k] < mn[k]) mn[k] = p[i + k];
        if (p[i + k] > mx[k]) mx[k] = p[i + k];
      }
    }
    for (var j = 0; j < t.length; j += 3) {
      var A = t[j] * 3, B = t[j + 1] * 3, C = t[j + 2] * 3;
      var ax = p[A], ay = p[A + 1], az = p[A + 2];
      var bx = p[B], by = p[B + 1], bz = p[B + 2];
      var cx = p[C], cy = p[C + 1], cz = p[C + 2];
      v += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
      var ux = bx - ax, uy = by - ay, uz = bz - az, wx = cx - ax, wy = cy - ay, wz = cz - az;
      var nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
      a += Math.sqrt(nx * nx + ny * ny + nz * nz);
    }
    return { vol: Math.abs(v) / 6, area: a / 2, caja: [mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]], min: mn, max: mx };
  }

  /* ¿Cerrada? Cada arista dirigida debe aparecer una vez y su inversa otra. */
  function cerrada(m) {
    var t = m.t, n = m.p.length / 3, mapa = new Map(), i;
    for (i = 0; i < t.length; i += 3) {
      for (var k = 0; k < 3; k++) {
        var a = t[i + k], b = t[i + (k + 1) % 3], key = a * n + b;
        mapa.set(key, (mapa.get(key) || 0) + 1);
      }
    }
    var malas = 0;
    mapa.forEach(function (c, key) {
      var a = Math.floor(key / n), b = key - a * n;
      if (c !== 1 || mapa.get(b * n + a) !== 1) malas++;
    });
    return malas;
  }

  /* ============================================================ 3MF === */

  var CRC = (function () {
    var t = new Uint32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c >>> 0;
    }
    return t;
  })();
  function crc32(u8) {
    var c = 0xFFFFFFFF;
    for (var i = 0; i < u8.length; i++) c = CRC[(c ^ u8[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }
  function comprimir(u8) {
    if (typeof CompressionStream === 'undefined') return Promise.resolve(null);
    try {
      var s = new Blob([u8]).stream().pipeThrough(new CompressionStream('deflate-raw'));
      return new Response(s).arrayBuffer().then(function (b) { return new Uint8Array(b); },
                                                function () { return null; });
    } catch (e) { return Promise.resolve(null); }
  }
  function zip(archivos) {
    var enc = new TextEncoder();
    return Promise.all(archivos.map(function (f) { return comprimir(f.datos); })).then(function (comp) {
      var partes = [], central = [], off = 0;
      archivos.forEach(function (f, i) {
        var nombre = enc.encode(f.nombre), crc = crc32(f.datos);
        var usar = comp[i] && comp[i].length < f.datos.length;
        var cuerpo = usar ? comp[i] : f.datos, metodo = usar ? 8 : 0;
        var lh = new DataView(new ArrayBuffer(30));
        lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0, true);
        lh.setUint16(8, metodo, true); lh.setUint16(10, 0, true); lh.setUint16(12, 33, true);
        lh.setUint32(14, crc, true); lh.setUint32(18, cuerpo.length, true);
        lh.setUint32(22, f.datos.length, true); lh.setUint16(26, nombre.length, true); lh.setUint16(28, 0, true);
        partes.push(lh.buffer, nombre, cuerpo);
        var ch = new DataView(new ArrayBuffer(46));
        ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true);
        ch.setUint16(8, 0, true); ch.setUint16(10, metodo, true); ch.setUint16(12, 0, true);
        ch.setUint16(14, 33, true); ch.setUint32(16, crc, true); ch.setUint32(20, cuerpo.length, true);
        ch.setUint32(24, f.datos.length, true); ch.setUint16(28, nombre.length, true);
        ch.setUint32(42, off, true);
        central.push(ch.buffer, nombre);
        off += 30 + nombre.length + cuerpo.length;
      });
      var tamC = 0;
      central.forEach(function (c) { tamC += c.byteLength; });
      var fin = new DataView(new ArrayBuffer(22));
      fin.setUint32(0, 0x06054b50, true);
      fin.setUint16(8, archivos.length, true); fin.setUint16(10, archivos.length, true);
      fin.setUint32(12, tamC, true); fin.setUint32(16, off, true);
      return new Blob(partes.concat(central, [fin.buffer]), { type: 'model/3mf' });
    });
  }

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function num(x) { var r = Math.round(x * 1000) / 1000; return r === 0 ? '0' : String(r); }

  /* objetos: [{nombre, malla, color:'#rrggbb', material}] — cada uno queda
     como objeto propio del 3MF (Bambu Studio los abre como partes). */
  function hacer3MF(titulo, objetos) {
    var x = ['<?xml version="1.0" encoding="UTF-8"?>\n',
      '<model unit="millimeter" xml:lang="es-MX" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">\n',
      '<metadata name="Title">', esc(titulo), '</metadata>\n',
      '<metadata name="Application">Emisha regalos personalizados</metadata>\n',
      '<resources>\n<basematerials id="1">'];
    objetos.forEach(function (o) {
      x.push('<base name="', esc(o.material), '" displaycolor="', o.color.toUpperCase(), 'FF"/>');
    });
    x.push('</basematerials>\n');
    // Se recorre todo junto para dejar la pieza con su esquina en el origen.
    var mn = [Infinity, Infinity, Infinity];
    objetos.forEach(function (o) {
      for (var i = 0; i < o.malla.p.length; i += 3) {
        for (var k = 0; k < 3; k++) if (o.malla.p[i + k] < mn[k]) mn[k] = o.malla.p[i + k];
      }
    });
    objetos.forEach(function (o, n) {
      var p = o.malla.p, t = o.malla.t, i, trozo = [];
      x.push('<object id="', String(n + 2), '" type="model" name="', esc(o.nombre), '" pid="1" pindex="', String(n), '"><mesh><vertices>\n');
      for (i = 0; i < p.length; i += 3) {
        trozo.push('<vertex x="' + num(p[i] - mn[0]) + '" y="' + num(p[i + 1] - mn[1]) + '" z="' + num(p[i + 2] - mn[2]) + '"/>');
        if (trozo.length >= 4096) { x.push(trozo.join('\n'), '\n'); trozo = []; }
      }
      if (trozo.length) x.push(trozo.join('\n'), '\n');
      trozo = [];
      x.push('</vertices><triangles>\n');
      for (i = 0; i < t.length; i += 3) {
        trozo.push('<triangle v1="' + t[i] + '" v2="' + t[i + 1] + '" v3="' + t[i + 2] + '"/>');
        if (trozo.length >= 4096) { x.push(trozo.join('\n'), '\n'); trozo = []; }
      }
      if (trozo.length) x.push(trozo.join('\n'), '\n');
      x.push('</triangles></mesh></object>\n');
    });
    x.push('</resources>\n<build>');
    objetos.forEach(function (o, n) { x.push('<item objectid="', String(n + 2), '"/>'); });
    x.push('</build>\n</model>\n');
    var enc = new TextEncoder();
    return zip([
      { nombre: '[Content_Types].xml', datos: enc.encode('<?xml version="1.0" encoding="UTF-8"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>\n') },
      { nombre: '_rels/.rels', datos: enc.encode('<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>\n') },
      { nombre: '3D/3dmodel.model', datos: enc.encode(x.join('')) }
    ]);
  }

  /* ====================================================== LITOFANÍA === */

  var LITO = {
    TMIN: 0.8, TMAX: 3.2,
    ARCO: 100 * Math.PI / 180,          // curva: 100° de arco
    formas: {
      plano: { nombre: 'plana', borde: 3, tBorde: 3.2 },
      marco: { nombre: 'con marco y base', borde: 6, tBorde: 4.5, patas: true },
      curvo: { nombre: 'curva', borde: 3, tBorde: 3.2 }
    },
    tamanos: { '10x10': [100, 100], '15x10': [150, 100], '20x15': [200, 150] }
  };
  var lito = { foto: null, zoom: 1, cx: 0, cy: 0, brillo: 0, contraste: 0,
               forma: 'marco', tam: '15x10', orient: 'h', cant: 1, ultimo: null };

  function medidasLito() {
    var t = LITO.tamanos[lito.tam] || LITO.tamanos['15x10'];
    var W = t[0], H = t[1];
    if (lito.orient === 'v' && W !== H) { var s = W; W = H; H = s; }
    return { W: W, H: H, f: LITO.formas[lito.forma] || LITO.formas.marco };
  }

  /* Rectángulo de la foto que se ve, para un aspecto ancho/alto dado. */
  function recorte(aspecto) {
    var fw = lito.foto.width, fh = lito.foto.height, rw, rh;
    if (fw / fh > aspecto) { rh = fh; rw = fh * aspecto; } else { rw = fw; rh = fw / aspecto; }
    rw /= lito.zoom; rh /= lito.zoom;
    lito.cx = Math.min(fw - rw / 2, Math.max(rw / 2, lito.cx));
    lito.cy = Math.min(fh - rh / 2, Math.max(rh / 2, lito.cy));
    return { sx: lito.cx - rw / 2, sy: lito.cy - rh / 2, sw: rw, sh: rh };
  }

  var lienzoTmp = document.createElement('canvas');

  /* Mapa de alturas en una rejilla de (nx+1)×(ny+1) vértices: el borde a
     su grosor fijo y adentro la foto. j = 0 es la orilla de abajo. */
  function alturas(paso) {
    var m = medidasLito(), W = m.W, H = m.H, f = m.f;
    var nx = Math.max(4, Math.round(W / paso)), ny = Math.max(4, Math.round(H / paso));
    var dx = W / nx, dy = H / ny, B = f.borde;
    var i0 = Math.ceil(B / dx - 1e-9), i1 = Math.floor((W - B) / dx + 1e-9);
    var j0 = Math.ceil(B / dy - 1e-9), j1 = Math.floor((H - B) / dy + 1e-9);
    var ni = i1 - i0 + 1, nj = j1 - j0 + 1;
    var h = new Float32Array((nx + 1) * (ny + 1));
    h.fill(f.tBorde);
    var r = recorte(W - 2 * B > 0 ? (W - 2 * B) / (H - 2 * B) : W / H);
    lienzoTmp.width = ni; lienzoTmp.height = nj;
    var cx = lienzoTmp.getContext('2d', { willReadFrequently: true });
    cx.imageSmoothingEnabled = true;
    cx.imageSmoothingQuality = 'high';
    cx.fillStyle = '#fff';
    cx.fillRect(0, 0, ni, nj);
    cx.drawImage(lito.foto, r.sx, r.sy, r.sw, r.sh, 0, 0, ni, nj);
    var d = cx.getImageData(0, 0, ni, nj).data;
    var c = 1 + lito.contraste, b = lito.brillo, rango = LITO.TMAX - LITO.TMIN;
    for (var y = 0; y < nj; y++) {
      var j = j1 - y, fila = j * (nx + 1);
      for (var x = 0; x < ni; x++) {
        var k = (y * ni + x) * 4;
        var L = (0.299 * d[k] + 0.587 * d[k + 1] + 0.114 * d[k + 2]) / 255;
        L = (L - 0.5) * c + 0.5 + b;
        if (L < 0) L = 0; else if (L > 1) L = 1;
        h[fila + i0 + x] = LITO.TMIN + (1 - L) * rango;
      }
    }
    return { h: h, nx: nx, ny: ny, dx: dx, dy: dy, W: W, H: H, f: f };
  }

  /* Sólido cerrado a partir del mapa: frente con relieve, espalda lisa,
     costados. Coordenadas del parámetro (u a lo ancho, v hacia arriba,
     t = grosor hacia el que mira); se pasan al mundo de pie, viendo a -Y. */
  function mallaLito(hm, formaKey) {
    var nx = hm.nx, ny = hm.ny, dx = hm.dx, dy = hm.dy, W = hm.W, h = hm.h;
    var m = new Malla(), vx = nx + 1;
    var curvo = formaKey === 'curvo', R = W / LITO.ARCO;
    function a3(u, v, t) {
      if (!curvo) return [u, -t, v];
      var ang = (u / W - 0.5) * LITO.ARCO, r = R + t;
      return [r * Math.sin(ang), R - r * Math.cos(ang), v];
    }
    var i, j, q;
    for (j = 0; j <= ny; j++) {
      for (i = 0; i <= nx; i++) { q = a3(i * dx, j * dy, h[j * vx + i]); m.p.push(q[0], q[1], q[2]); }
    }
    var F = function (i, j) { return j * vx + i; };
    for (j = 0; j < ny; j++) {
      for (i = 0; i < nx; i++) {
        var a = F(i, j), b = F(i + 1, j), c = F(i + 1, j + 1), d = F(i, j + 1);
        m.tri(a, b, c); m.tri(a, c, d);
      }
    }
    // Anillo del contorno (antihorario visto desde el frente) y su espalda.
    var anillo = [];
    for (i = 0; i <= nx; i++) anillo.push(F(i, 0));
    for (j = 1; j <= ny; j++) anillo.push(F(nx, j));
    for (i = nx - 1; i >= 0; i--) anillo.push(F(i, ny));
    for (j = ny - 1; j >= 1; j--) anillo.push(F(0, j));
    var nF = vx * (ny + 1), espalda = new Int32Array(nF).fill(-1);
    var U = [], V = [];
    anillo.forEach(function (fi, k) {
      var ii = fi % vx, jj = (fi - ii) / vx;
      var q2 = a3(ii * dx, jj * dy, 0);
      m.p.push(q2[0], q2[1], q2[2]);
      espalda[fi] = nF + k;
      U[k] = ii; V[k] = jj;
    });
    var nB = anillo.length;
    for (var k = 0; k < nB; k++) {
      var fa = anillo[k], fb = anillo[(k + 1) % nB];
      m.tri(espalda[fa], espalda[fb], fb);
      m.tri(espalda[fa], fb, fa);
    }
    var B = function (i, j) { return espalda[F(i, j)]; };
    function triEspalda(p, q3, r) {
      // La espalda mira a -t: en el plano (u, v) va en sentido horario.
      var kp = p - nF, kq = q3 - nF, kr = r - nF;
      var s = (U[kq] - U[kp]) * (V[kr] - V[kp]) - (V[kq] - V[kp]) * (U[kr] - U[kp]);
      if (s > 0) m.tri(p, r, q3); else m.tri(p, q3, r);
    }
    for (j = 0; j < ny; j++) triEspalda(B(1, 0), B(0, j), B(0, j + 1));
    triEspalda(B(1, 0), B(0, ny), B(1, ny));
    for (i = 1; i <= nx - 2; i++) {
      triEspalda(B(i, 0), B(i + 1, 0), B(i + 1, ny));
      triEspalda(B(i, 0), B(i + 1, ny), B(i, ny));
    }
    for (j = 0; j < ny; j++) triEspalda(B(nx - 1, 0), B(nx, j), B(nx, j + 1));
    triEspalda(B(nx - 1, 0), B(nx, ny), B(nx - 1, ny));

    // Marco con base: dos patas bajo la orilla de abajo, centradas en el grosor.
    if (hm.f.patas) {
      var tb = hm.f.tBorde, ancho = Math.min(32, W * 0.24), fondo = 36, alto = 6;
      var yc = -tb / 2;
      m.caja(-3, yc - fondo / 2, -alto, ancho, yc + fondo / 2, 0);
      m.caja(W - ancho, yc - fondo / 2, -alto, W + 3, yc + fondo / 2, 0);
    }
    return m;
  }

  /* -------------------------------------------- interfaz de litofanía */

  var litoEls = {
    zona: $('#lito-zona'), input: $('#lito-foto'), error: $('#lito-error'),
    editor: $('#lito-editor'), recorte: $('#lito-recorte'), luz: $('#lito-luz'),
    zoom: $('#lito-zoom'), brillo: $('#lito-brillo'), contraste: $('#lito-contraste'),
    forma: $('#lito-forma'), tam: $('#lito-tam'), orient: $('#lito-orient'), cant: $('#lito-cant')
  };

  function errorLito(t) { litoEls.error.textContent = t || ''; litoEls.error.hidden = !t; }

  function cargarFoto(archivo) {
    errorLito('');
    if (!archivo) return;
    if (archivo.type && !/^image\//.test(archivo.type)) { errorLito('Ese archivo no es una foto. Elige un JPG o PNG.'); return; }
    var url = URL.createObjectURL(archivo);
    var img = new Image();
    img.onload = function () {
      var MAX = 1600, w = img.naturalWidth, h = img.naturalHeight, s = Math.min(1, MAX / Math.max(w, h));
      var c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(w * s)); c.height = Math.max(1, Math.round(h * s));
      var cx = c.getContext('2d');
      cx.imageSmoothingQuality = 'high';
      cx.drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      lito.foto = c; lito.zoom = 1; lito.cx = c.width / 2; lito.cy = c.height / 2;
      litoEls.zoom.value = 1;
      litoEls.editor.classList.remove('is-hidden');
      litoEls.zona.classList.add('rg-subir--lista');
      $('[data-lito-subir-txt]').textContent = 'Cambiar la foto';
      cambioLito(true);
    };
    img.onerror = function () {
      URL.revokeObjectURL(url);
      errorLito('No pudimos abrir esa foto en este navegador. Prueba con un JPG o PNG (en iPhone: compartir → guardar como JPG, o una captura de pantalla).');
    };
    img.src = url;
  }

  function dibujarRecorte() {
    var m = medidasLito(), B = m.f.borde;
    var asp = (m.W - 2 * B) / (m.H - 2 * B);
    var c = litoEls.recorte, base = 640;
    var w = asp >= 1 ? base : Math.round(base * asp), h = asp >= 1 ? Math.round(base / asp) : base;
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    var r = recorte(asp), cx = c.getContext('2d');
    cx.imageSmoothingQuality = 'high';
    cx.drawImage(lito.foto, r.sx, r.sy, r.sw, r.sh, 0, 0, w, h);
  }

  function dibujarLuz() {
    var m = medidasLito();
    var hm = alturas(Math.max(m.W, m.H) / 360);
    var w = hm.nx + 1, hh = hm.ny + 1, c = litoEls.luz;
    if (c.width !== w || c.height !== hh) { c.width = w; c.height = hh; }
    var cx = c.getContext('2d'), img = cx.createImageData(w, hh), d = img.data;
    var K = 1.35, cal = [255, 226, 178];
    for (var j = 0; j < hh; j++) {
      var y = hh - 1 - j;
      for (var i = 0; i < w; i++) {
        var T = Math.exp(-K * (hm.h[j * w + i] - LITO.TMIN));
        var g = Math.pow(T, 0.8) * 0.97 + 0.02, k = (y * w + i) * 4;
        d[k] = cal[0] * g; d[k + 1] = cal[1] * g; d[k + 2] = cal[2] * g; d[k + 3] = 255;
      }
    }
    cx.putImageData(img, 0, 0);
  }

  var cuadroLito = 0, esperaLito = 0;
  function cambioLito(inmediato) {
    if (!lito.foto) return;
    if (!cuadroLito) {
      cuadroLito = requestAnimationFrame(function () {
        cuadroLito = 0;
        dibujarRecorte();
        dibujarLuz();
      });
    }
    clearTimeout(esperaLito);
    esperaLito = setTimeout(rehacerLito, inmediato ? 0 : 260);
  }

  function rehacerLito() {
    if (!lito.foto) return;
    var m = medidasLito();
    // Malla completa (la que se imprime y se cobra): ~0.4 mm por celda,
    // hasta ~110 mil celdas. La del visor es más gruesa para que gire ligera.
    var paso = Math.max(0.4, Math.sqrt(m.W * m.H / 110000));
    var completa = mallaLito(alturas(paso), lito.forma);
    var med = medir(completa);
    var vista = mallaLito(alturas(Math.max(m.W, m.H) / 140), lito.forma);
    lito.ultimo = { malla: completa, med: med, W: m.W, H: m.H, forma: lito.forma };
    if (modo === 'lito') {
      mostrarVisor([{ tri: sopa(vista), color: [0.95, 0.94, 0.9] }],
        (m.W / 10) + ' × ' + (m.H / 10) + ' cm · PLA blanco · arrastra para girar');
      precio();
    }
  }

  // Arrastrar y acercar la foto en el recorte (ratón, dedo y pellizco).
  (function () {
    var c = litoEls.recorte, ptrs = {}, dist0 = 0, zoom0 = 1;
    function escala() {
      var m = medidasLito(), B = m.f.borde, r = recorte((m.W - 2 * B) / (m.H - 2 * B));
      return r.sw / c.getBoundingClientRect().width;
    }
    function distancia() {
      var k = Object.keys(ptrs);
      if (k.length < 2) return 0;
      var a = ptrs[k[0]], b = ptrs[k[1]];
      return Math.hypot(a.x - b.x, a.y - b.y);
    }
    c.addEventListener('pointerdown', function (e) {
      c.setPointerCapture(e.pointerId);
      ptrs[e.pointerId] = { x: e.clientX, y: e.clientY };
      if (Object.keys(ptrs).length === 2) { dist0 = distancia(); zoom0 = lito.zoom; }
    });
    c.addEventListener('pointermove', function (e) {
      var p = ptrs[e.pointerId];
      if (!p || !lito.foto) return;
      var n = Object.keys(ptrs).length;
      if (n === 1) {
        var s = escala();
        lito.cx -= (e.clientX - p.x) * s;
        lito.cy -= (e.clientY - p.y) * s;
      }
      p.x = e.clientX; p.y = e.clientY;
      if (n === 2 && dist0 > 0) {
        lito.zoom = Math.min(4, Math.max(1, zoom0 * distancia() / dist0));
        litoEls.zoom.value = lito.zoom;
      }
      cambioLito();
    });
    function soltar(e) { delete ptrs[e.pointerId]; dist0 = 0; }
    c.addEventListener('pointerup', soltar);
    c.addEventListener('pointercancel', soltar);
    c.addEventListener('wheel', function (e) {
      if (!lito.foto) return;
      e.preventDefault();
      lito.zoom = Math.min(4, Math.max(1, lito.zoom * Math.exp(-e.deltaY * 0.0015)));
      litoEls.zoom.value = lito.zoom;
      cambioLito();
    }, { passive: false });
  })();

  litoEls.input.addEventListener('change', function () { cargarFoto(litoEls.input.files[0]); litoEls.input.value = ''; });
  ['dragenter', 'dragover'].forEach(function (ev) {
    litoEls.zona.addEventListener(ev, function (e) { e.preventDefault(); litoEls.zona.classList.add('is-over'); });
  });
  ['dragleave', 'drop'].forEach(function (ev) {
    litoEls.zona.addEventListener(ev, function (e) { e.preventDefault(); litoEls.zona.classList.remove('is-over'); });
  });
  litoEls.zona.addEventListener('drop', function (e) { if (e.dataTransfer.files[0]) cargarFoto(e.dataTransfer.files[0]); });
  litoEls.zona.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); litoEls.input.click(); }
  });
  litoEls.zoom.addEventListener('input', function () { lito.zoom = +litoEls.zoom.value; cambioLito(); });
  litoEls.brillo.addEventListener('input', function () { lito.brillo = +litoEls.brillo.value; cambioLito(); });
  litoEls.contraste.addEventListener('input', function () { lito.contraste = +litoEls.contraste.value; cambioLito(); });
  ['forma', 'tam', 'orient'].forEach(function (k) {
    litoEls[k].addEventListener('change', function () { lito[k] = litoEls[k].value; cambioLito(true); });
  });
  litoEls.cant.addEventListener('input', function () { lito.cant = cantidadDe(litoEls.cant, 20); precio(); });

  function cantidadDe(el, max) {
    var n = Math.floor(+el.value);
    return n >= 1 ? Math.min(max, n) : 1;
  }

  /* ======================================================= LETRERO === */

  var FUENTES = [
    { id: 'pacifico', fam: 'EmishaPacifico', peso: '400', nombre: 'Cursiva', url: '/assets/fonts/regalos/pacifico-latin.woff2' },
    { id: 'fredoka', fam: 'EmishaFredoka', peso: '600', nombre: 'Redondeada', url: '/assets/fonts/regalos/fredoka-600-latin.woff2' },
    { id: 'anton', fam: 'EmishaAnton', peso: '400', nombre: 'Gruesa', url: '/assets/fonts/regalos/anton-latin.woff2' }
  ];
  /* Colores de nuestra línea PLA Matte (el tono en pantalla es aproximado). */
  var COLORES = [
    { id: 'deep-red', nombre: 'Rojo', prod: 'PLA Matte Deep Red', hex: '#b0242c' },
    { id: 'deep-green', nombre: 'Verde', prod: 'PLA Matte Deep Green', hex: '#1f5a3b' },
    { id: 'pearl-white', nombre: 'Blanco', prod: 'PLA Matte Pearl White', hex: '#f1eee6' },
    { id: 'midnight-black', nombre: 'Negro', prod: 'PLA Matte Midnight Black', hex: '#232427' },
    { id: 'sunbean-yellow', nombre: 'Amarillo', prod: 'PLA Matte Sunbean Yellow', hex: '#f0bf2f' },
    { id: 'deep-blue', nombre: 'Azul marino', prod: 'PLA Matte Deep Blue', hex: '#203c74' },
    { id: 'soft-blue', nombre: 'Azul', prod: 'PLA Matte Soft Blue', hex: '#5d8fcf' },
    { id: 'powder-blue', nombre: 'Azul cielo', prod: 'PLA Matte Powder Blue', hex: '#a8c9e6' },
    { id: 'soft-pink', nombre: 'Rosa', prod: 'PLA Matte Soft Pink', hex: '#efb3c2' },
    { id: 'olive-green', nombre: 'Verde olivo', prod: 'PLA Matte Olive Green', hex: '#6d7244' },
    { id: 'clay', nombre: 'Barro', prod: 'PLA Matte Clay', hex: '#b8775a' },
    { id: 'soft-grey', nombre: 'Gris', prod: 'PLA Matte Soft Grey', hex: '#a4a7ac' }
  ];
  var TAMANOS = {
    'llavero':   { nombre: 'Llavero', ancho: 60, base: 3, letras: 1.6, margen: 3, ro: 4.5, ri: 2.2, alto: 30, paso: 0.15 },
    'llavero-g': { nombre: 'Llavero grande', ancho: 80, base: 3, letras: 1.6, margen: 3.5, ro: 5, ri: 2.4, alto: 38, paso: 0.18 },
    'letrero':   { nombre: 'Letrero', ancho: 120, base: 4, letras: 2, margen: 5, ro: 5.5, ri: 2.6, alto: 60, paso: 0.22 },
    'letrero-g': { nombre: 'Letrero grande', ancho: 200, base: 5, letras: 2.5, margen: 7, ro: 6, ri: 3, alto: 90, paso: 0.3 }
  };
  var FORMAS_BASE = { contorno: 'siguiendo las letras', rect: 'rectángulo redondeado', capsula: 'cápsula' };

  var letrero = { l1: 'Sofía', l2: '', fuente: 'pacifico', tam: 'llavero', forma: 'contorno',
                  base: 'deep-red', letras: 'pearl-white', argolla: true, cant: 1, ultimo: null };
  var fuentesListas = false;

  var letEls = {
    l1: $('#let-linea1'), l2: $('#let-linea2'), tam: $('#let-tam'), forma: $('#let-forma'),
    cant: $('#let-cant'), argolla: $('#let-argolla'), fuentes: $('#let-fuentes'),
    cBase: $('#let-color-base'), cLetras: $('#let-color-letras'), error: $('#let-error')
  };

  function fuenteDe(id) { return FUENTES.filter(function (f) { return f.id === id; })[0] || FUENTES[0]; }
  function colorDe(id) { return COLORES.filter(function (c) { return c.id === id; })[0] || COLORES[0]; }
  function rgb(hex) {
    var n = parseInt(hex.slice(1), 16);
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  }

  /* Botones tipo radio (letra y colores). */
  function radios(cont, lista, actual, pintar, alElegir) {
    cont.innerHTML = '';
    lista.forEach(function (it) {
      var b = document.createElement('button');
      b.type = 'button';
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', it.id === actual ? 'true' : 'false');
      b.dataset.id = it.id;
      pintar(b, it);
      b.addEventListener('click', function () {
        Array.prototype.forEach.call(cont.children, function (x) { x.setAttribute('aria-checked', x === b ? 'true' : 'false'); });
        alElegir(it.id);
      });
      cont.appendChild(b);
    });
  }
  radios(letEls.fuentes, FUENTES, letrero.fuente, function (b, f) {
    b.className = 'rg-fuente';
    b.style.fontFamily = f.fam + ', sans-serif';
    b.style.fontWeight = f.peso;
    b.innerHTML = '<span>Abc</span><small>' + f.nombre + '</small>';
  }, function (id) { letrero.fuente = id; cambioLetrero(); });
  function pintarColor(b, c) {
    b.className = 'rg-color';
    b.title = c.prod;
    b.innerHTML = '<i style="background:' + c.hex + '"></i>' + c.nombre;
  }
  radios(letEls.cBase, COLORES, letrero.base, pintarColor, function (id) { letrero.base = id; cambioLetrero(); });
  radios(letEls.cLetras, COLORES, letrero.letras, pintarColor, function (id) { letrero.letras = id; cambioLetrero(); });

  function cargarFuentes() {
    if (!('FontFace' in window) || !document.fonts) { fuentesListas = true; return Promise.resolve(); }
    return Promise.all(FUENTES.map(function (f) {
      var ff = new FontFace(f.fam, 'url(' + f.url + ') format("woff2")', { weight: f.peso });
      document.fonts.add(ff);
      return ff.load().catch(function () { return null; });
    })).then(function () { fuentesListas = true; });
  }

  var medidor = document.createElement('canvas').getContext('2d');

  /* Acomodo en mm con Y hacia abajo (como el canvas). Devuelve todo lo que
     hace falta para dibujar la base y las letras a cualquier resolución. */
  function acomodo() {
    var T = TAMANOS[letrero.tam] || TAMANOS.llavero, f = fuenteDe(letrero.fuente);
    var lineas = [letrero.l1.trim(), letrero.l2.trim()].filter(Boolean);
    if (!lineas.length) return null;
    // Con dos líneas, la segunda (una frase) va más chica que el nombre.
    var REF = 100, info = [], y = 0, ancho = 0, bajaAnt = 0;
    lineas.forEach(function (txt, n) {
      var px = n === 0 ? REF : REF * 0.55;
      medidor.font = f.peso + ' ' + px + 'px ' + f.fam + ', sans-serif';
      var mt = medidor.measureText(txt);
      var izq = mt.actualBoundingBoxLeft || 0, der = mt.actualBoundingBoxRight || mt.width;
      var sube = mt.actualBoundingBoxAscent || px * 0.75, baja = mt.actualBoundingBoxDescent || px * 0.2;
      if (n > 0) y += bajaAnt + REF * 0.1 + sube;
      bajaAnt = baja;
      info.push({ txt: txt, px: px, x: (izq - der) / 2, y: y, sube: sube, baja: baja, w: izq + der });
      ancho = Math.max(ancho, izq + der);
    });
    var arriba = -info[0].sube, abajo = info[info.length - 1].y + info[info.length - 1].baja;
    var altoRef = abajo - arriba;
    var extra = letrero.argolla ? 2 * T.ro + 1 : 0;
    var s = (T.ancho - 2 * T.margen - extra) / ancho;
    if (altoRef * s > T.alto - 2 * T.margen) s = (T.alto - 2 * T.margen) / altoRef;
    var cy = (arriba + abajo) / 2;
    var lin = info.map(function (l) {
      return { txt: l.txt, px: l.px * s, x: l.x * s, y: (l.y - cy) * s, w: l.w * s,
               arriba: (l.y - l.sube - cy) * s, abajo: (l.y + l.baja - cy) * s };
    });
    var tw = ancho * s, th = altoRef * s;
    return { T: T, f: f, lin: lin, tw: tw, th: th };
  }

  function dibujarLetras(cx, a) {
    cx.fillStyle = '#000';
    cx.textAlign = 'left';
    cx.textBaseline = 'alphabetic';
    a.lin.forEach(function (l) {
      cx.font = a.f.peso + ' ' + l.px + 'px ' + a.f.fam + ', sans-serif';
      cx.fillText(l.txt, l.x, l.y);
    });
  }

  function redondeado(cx, x0, y0, x1, y1, r) {
    r = Math.min(r, (x1 - x0) / 2, (y1 - y0) / 2);
    cx.beginPath();
    cx.moveTo(x0 + r, y0);
    cx.arcTo(x1, y0, x1, y1, r); cx.arcTo(x1, y1, x0, y1, r);
    cx.arcTo(x0, y1, x0, y0, r); cx.arcTo(x0, y0, x1, y0, r);
    cx.closePath();
    cx.fill();
  }

  /* La base: forma + argolla, y luego se le quita el agujero. Devuelve
     también la caja en mm para saber cuánto canvas hace falta. */
  function planBase(a) {
    var T = a.T, m = T.margen, hw = a.tw / 2, hh = a.th / 2;
    var x0 = -hw - m, x1 = hw + m, y0 = -hh - m, y1 = hh + m;
    var hueco = null;
    if (letrero.forma === 'contorno') {
      if (letrero.argolla) {
        var hy = (a.lin[0].arriba + a.lin[0].abajo) / 2;
        hueco = { x: -hw - m - T.ro + 1.2, y: hy };
        x0 = Math.min(x0, hueco.x - T.ro);
      }
    } else {
      var alto = y1 - y0;
      if (letrero.argolla) {
        if (letrero.forma === 'capsula') {
          x0 = Math.min(x0 - 2 * T.ro, -hw - 1.5 - T.ri - alto / 2);
          hueco = { x: x0 + alto / 2, y: 0 };
        } else {
          x0 -= 2 * T.ro;
          hueco = { x: x0 + T.ro + 0.6, y: 0 };
        }
      }
    }
    return { x0: x0, x1: x1, y0: y0, y1: y1, hueco: hueco };
  }

  function dibujarBase(cx, a, pb) {
    var T = a.T, m = T.margen;
    cx.fillStyle = '#000'; cx.strokeStyle = '#000';
    if (letrero.forma === 'contorno') {
      cx.lineJoin = 'round'; cx.lineCap = 'round';
      cx.lineWidth = 2 * m;
      a.lin.forEach(function (l) {
        cx.font = a.f.peso + ' ' + l.px + 'px ' + a.f.fam + ', sans-serif';
        cx.strokeText(l.txt, l.x, l.y);
        cx.fillText(l.txt, l.x, l.y);
      });
      // Une las dos líneas y lo de adentro (huecos de la «o», espacios).
      a.lin.forEach(function (l) {
        cx.fillRect(-l.w / 2 + l.w * 0.04, l.arriba + (l.abajo - l.arriba) * 0.3, l.w * 0.92, (l.abajo - l.arriba) * 0.4);
      });
      if (a.lin.length > 1) {
        var w = Math.min(a.lin[0].w, a.lin[1].w) * 0.5;
        cx.fillRect(-w / 2, (a.lin[0].arriba + a.lin[0].abajo) / 2, w, (a.lin[1].arriba + a.lin[1].abajo) / 2 - (a.lin[0].arriba + a.lin[0].abajo) / 2);
      }
      if (pb.hueco) {
        cx.beginPath(); cx.arc(pb.hueco.x, pb.hueco.y, T.ro, 0, 2 * Math.PI); cx.fill();
        cx.fillRect(pb.hueco.x, pb.hueco.y - T.ro * 0.75, -pb.hueco.x - a.tw / 2 + a.tw * 0.12, T.ro * 1.5);
      }
    } else {
      var r = letrero.forma === 'capsula' ? (pb.y1 - pb.y0) / 2 : Math.min(T.margen * 1.6, 8);
      redondeado(cx, pb.x0, pb.y0, pb.x1, pb.y1, r);
    }
    if (pb.hueco) {
      cx.globalCompositeOperation = 'destination-out';
      cx.beginPath(); cx.arc(pb.hueco.x, pb.hueco.y, T.ri, 0, 2 * Math.PI); cx.fill();
      cx.globalCompositeOperation = 'source-over';
    }
  }

  /* Dibuja con `fn` en un canvas de `paso` mm por píxel que cubre la caja
     (más un margen vacío) y devuelve la rejilla de opacidad. */
  function rasterizar(caja, paso, fn) {
    var pad = 3 * paso;
    var X0 = caja.x0 - pad, Y0 = caja.y0 - pad;
    var cols = Math.ceil((caja.x1 - caja.x0 + 2 * pad) / paso) + 1;
    var filas = Math.ceil((caja.y1 - caja.y0 + 2 * pad) / paso) + 1;
    var c = document.createElement('canvas');
    c.width = cols; c.height = filas;
    var cx = c.getContext('2d', { willReadFrequently: true });
    cx.setTransform(1 / paso, 0, 0, 1 / paso, -X0 / paso, -Y0 / paso);
    fn(cx);
    var d = cx.getImageData(0, 0, cols, filas).data, a = new Uint8Array(cols * filas);
    for (var i = 0; i < a.length; i++) a[i] = d[i * 4 + 3];
    // Orilla siempre vacía: así el contorno nunca toca el borde de la rejilla.
    for (var x = 0; x < cols; x++) { a[x] = 0; a[(filas - 1) * cols + x] = 0; }
    for (var y = 0; y < filas; y++) { a[y * cols] = 0; a[y * cols + cols - 1] = 0; }
    return { a: a, cols: cols, filas: filas, X0: X0, Y0: Y0, paso: paso };
  }

  /* Marching squares con extrusión: cada celda aporta su polígono (convexo,
     con vértices en el borde de la celda) arriba y abajo, y una pared por
     cada tramo de contorno. Los cruces se calculan por arista, así que dos
     celdas vecinas comparten exactamente el mismo punto: malla cerrada. */
  function extruir(g, z0, z1) {
    var cols = g.cols, filas = g.filas, a = g.a, paso = g.paso;
    var nV = cols * filas;
    var idEsq = new Int32Array(nV).fill(-1), idH = new Int32Array(nV).fill(-1), idV = new Int32Array(nV).fill(-1);
    var xs = [], ys = [];
    function s(i, j) { return a[(filas - 1 - j) * cols + i] / 255; }
    function px(i) { return g.X0 + (i + 0.5) * paso; }
    function py(j) { return -(g.Y0 + (filas - 1 - j + 0.5) * paso); }
    function nuevo(x, y) { xs.push(x); ys.push(y); return xs.length - 1; }
    function esq(i, j) {
      var k = j * cols + i;
      if (idEsq[k] < 0) idEsq[k] = nuevo(px(i), py(j));
      return idEsq[k];
    }
    function corte(sa, sb) { var t = (0.5 - sa) / (sb - sa); return t < 0.02 ? 0.02 : (t > 0.98 ? 0.98 : t); }
    function cruceH(i, j) {   // entre (i,j) y (i+1,j)
      var k = j * cols + i;
      if (idH[k] < 0) idH[k] = nuevo(px(i) + corte(s(i, j), s(i + 1, j)) * paso, py(j));
      return idH[k];
    }
    function cruceV(i, j) {   // entre (i,j) y (i,j+1)
      var k = j * cols + i;
      if (idV[k] < 0) idV[k] = nuevo(px(i), py(j) + corte(s(i, j), s(i, j + 1)) * paso);
      return idV[k];
    }
    var caras = [], paredes = [];
    var poli = [], esCruce = [];
    for (var j = 0; j < filas - 1; j++) {
      for (var i = 0; i < cols - 1; i++) {
        var v0 = s(i, j) >= 0.5, v1 = s(i + 1, j) >= 0.5, v2 = s(i + 1, j + 1) >= 0.5, v3 = s(i, j + 1) >= 0.5;
        if (!v0 && !v1 && !v2 && !v3) continue;
        poli.length = 0; esCruce.length = 0;
        if (v0) { poli.push(esq(i, j)); esCruce.push(false); }
        if (v0 !== v1) { poli.push(cruceH(i, j)); esCruce.push(true); }
        if (v1) { poli.push(esq(i + 1, j)); esCruce.push(false); }
        if (v1 !== v2) { poli.push(cruceV(i + 1, j)); esCruce.push(true); }
        if (v2) { poli.push(esq(i + 1, j + 1)); esCruce.push(false); }
        if (v2 !== v3) { poli.push(cruceH(i, j + 1)); esCruce.push(true); }
        if (v3) { poli.push(esq(i, j + 1)); esCruce.push(false); }
        if (v3 !== v0) { poli.push(cruceV(i, j)); esCruce.push(true); }
        var n = poli.length;
        for (var k = 1; k < n - 1; k++) caras.push(poli[0], poli[k], poli[k + 1]);
        for (k = 0; k < n; k++) {
          var k2 = (k + 1) % n;
          if (esCruce[k] && esCruce[k2]) paredes.push(poli[k], poli[k2]);
        }
      }
    }
    var m = new Malla();
    for (var q = 0; q < xs.length; q++) { m.p.push(xs[q], ys[q], z0, xs[q], ys[q], z1); }
    for (q = 0; q < caras.length; q += 3) {
      var A = caras[q], B = caras[q + 1], C = caras[q + 2];
      m.tri(2 * A + 1, 2 * B + 1, 2 * C + 1);     // arriba
      m.tri(2 * A, 2 * C, 2 * B);                 // abajo
    }
    for (q = 0; q < paredes.length; q += 2) {
      var P = paredes[q], R = paredes[q + 1];
      m.tri(2 * P, 2 * R, 2 * R + 1);
      m.tri(2 * P, 2 * R + 1, 2 * P + 1);
    }
    return m;
  }

  function errorLetrero(t) { letEls.error.textContent = t || ''; letEls.error.hidden = !t; }

  function rehacerLetrero() {
    if (!fuentesListas) return;
    var a = acomodo();
    if (!a) {
      errorLetrero('Escribe un nombre o un texto.');
      letrero.ultimo = null;
      if (modo === 'letrero') { ocultarPrecio(); }
      return;
    }
    errorLetrero('');
    var T = a.T, pb = planBase(a);
    var cajaB = { x0: pb.x0 - T.ro, x1: pb.x1, y0: pb.y0 - T.margen, y1: pb.y1 + T.margen };
    // El paso se agranda si la pieza es grande: tope de ~250 mil celdas por capa.
    var area = (cajaB.x1 - cajaB.x0) * (cajaB.y1 - cajaB.y0);
    var pasoL = Math.max(T.paso, Math.sqrt(area / 250000));
    var pasoB = Math.max(pasoL * 1.5, 0.25);
    var gB = rasterizar(cajaB, pasoB, function (cx) { dibujarBase(cx, a, pb); });
    var gL = rasterizar(cajaB, pasoL, function (cx) { dibujarLetras(cx, a); });
    var base = extruir(gB, 0, T.base);
    var letras = extruir(gL, T.base, T.base + T.letras);
    var mb = medir(base), ml = medir(letras);
    var todo = { p: base.p.concat(letras.p), t: [] };
    var off = base.p.length / 3;
    todo.t = base.t.concat(letras.t.map(function (x) { return x + off; }));
    var med = medir(todo);
    letrero.ultimo = { base: base, letras: letras, med: med, a: a, mb: mb, ml: ml };
    if (modo === 'letrero') {
      mostrarVisor([{ tri: sopa(base), color: rgb(colorDe(letrero.base).hex) },
                    { tri: sopa(letras), color: rgb(colorDe(letrero.letras).hex) }],
        cm(med.caja[0]) + ' × ' + cm(med.caja[1]) + ' cm · ' + (T.base + T.letras).toFixed(1) + ' mm de grueso · arrastra para girar');
      precio();
    }
  }
  function cm(mm) { return (Math.round(mm) / 10).toLocaleString('es-MX'); }

  var esperaLet = 0;
  function cambioLetrero() {
    clearTimeout(esperaLet);
    esperaLet = setTimeout(rehacerLetrero, 160);
  }
  letEls.l1.addEventListener('input', function () { letrero.l1 = letEls.l1.value; cambioLetrero(); });
  letEls.l2.addEventListener('input', function () { letrero.l2 = letEls.l2.value; cambioLetrero(); });
  letEls.tam.addEventListener('change', function () {
    letrero.tam = letEls.tam.value;
    // La argolla tiene sentido de entrada en el llavero, no en el letrero.
    letrero.argolla = /^llavero/.test(letrero.tam);
    letEls.argolla.checked = letrero.argolla;
    cambioLetrero();
  });
  letEls.forma.addEventListener('change', function () { letrero.forma = letEls.forma.value; cambioLetrero(); });
  letEls.argolla.addEventListener('change', function () { letrero.argolla = letEls.argolla.checked; cambioLetrero(); });
  letEls.cant.addEventListener('input', function () { letrero.cant = cantidadDe(letEls.cant, 50); precio(); });

  /* ================================================ visor y pestañas === */

  var modo = 'lito';
  var visor = $('#rg-visor'), lienzo = $('#rg-lienzo'), visorNota = $('#rg-visor-nota'), ctrl = null;
  var soportaGL = (function () {
    try { var c = document.createElement('canvas'); return !!(c.getContext('webgl') || c.getContext('experimental-webgl')); }
    catch (e) { return false; }
  })();

  function mostrarVisor(datos, nota) {
    visor.classList.remove('is-hidden');
    visorNota.textContent = soportaGL ? nota : 'Tu navegador no muestra la vista 3D, pero el precio y el pedido funcionan igual.';
    if (!soportaGL || !window.EmishaPreview) return;
    if (!ctrl) ctrl = window.EmishaPreview.montar(lienzo, datos);
    else ctrl.actualizar(datos);
  }

  function elegirModo(nuevo) {
    modo = nuevo;
    Array.prototype.forEach.call(document.querySelectorAll('[data-tab]'), function (b) {
      var si = b.dataset.tab === nuevo;
      b.classList.toggle('visor-btn--activo', si);
      b.setAttribute('aria-selected', si ? 'true' : 'false');
      b.tabIndex = si ? 0 : -1;
    });
    $('#panel-lito').hidden = nuevo !== 'lito';
    $('#panel-letrero').hidden = nuevo !== 'letrero';
    visor.classList.add('is-hidden');
    ocultarPrecio();
    if (nuevo === 'lito') { if (lito.foto) rehacerLito(); }
    else rehacerLetrero();
    try { history.replaceState(null, '', nuevo === 'letrero' ? '#letrero' : location.pathname + location.search); } catch (e) {}
  }
  Array.prototype.forEach.call(document.querySelectorAll('[data-tab]'), function (b) {
    b.addEventListener('click', function () { elegirModo(b.dataset.tab); });
    b.addEventListener('keydown', function (e) {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      var otro = b.dataset.tab === 'lito' ? 'letrero' : 'lito';
      elegirModo(otro);
      $('[data-tab="' + otro + '"]').focus();
    });
  });

  /* ========================================================= precio === */
  var LITO_LENTO = 1.5;   // litofanía: capas finas, ~1.5× el tiempo normal

  var resultado = $('#rg-resultado'), totalEl = $('#rg-total'), detalleEl = $('#rg-detalle');
  var btnWa = $('#rg-wa'), btnPagar = $('#rg-pagar');
  var cotActual = null;

  function ocultarPrecio() { resultado.classList.add('is-hidden'); cotActual = null; btnPagar.disabled = true; }

  /* La pieza de ahora, ya cotizada: lo que se muestra es lo que se cobra. */
  function cotizacion() {
    if (!Q) return null;
    var pieza;
    if (modo === 'lito') {
      var u = lito.ultimo;
      if (!u) return null;
      var f = LITO.formas[u.forma];
      pieza = {
        med: u.med, relleno: 1, colores: 1, cant: lito.cant,
        archivo: 'litofania-' + (u.W / 10) + 'x' + (u.H / 10) + '-' + u.forma + '.3mf',
        titulo: 'Litofanía ' + (u.W / 10) + ' × ' + (u.H / 10) + ' cm ' + f.nombre,
        nota: 'Litofanía ' + (u.W / 10) + '×' + (u.H / 10) + ' cm ' + f.nombre + ' · PLA blanco · 100 % relleno, imprimir de pie · ' + LITO.TMIN + '–' + LITO.TMAX + ' mm',
        wa: ['Hola, quiero una litofanía:', '',
             '• ' + (u.W / 10) + ' × ' + (u.H / 10) + ' cm, ' + f.nombre,
             '• PLA blanco', '• Cantidad: ' + lito.cant],
        objetos: function () { return [{ nombre: 'Litofania', malla: u.malla, color: '#F4F2EC', material: 'PLA blanco' }]; }
      };
    } else {
      var L = letrero.ultimo;
      if (!L) return null;
      var cb = colorDe(letrero.base), cl = colorDe(letrero.letras), T = L.a.T;
      var texto = [letrero.l1.trim(), letrero.l2.trim()].filter(Boolean).join(' / ');
      var dos = cb.id !== cl.id;
      var slug = texto.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'nombre';
      var tamTxt = cm(L.med.caja[0]) + ' × ' + cm(L.med.caja[1]) + ' cm';
      pieza = {
        med: L.med, relleno: 0.15, colores: dos ? 2 : 1, cant: letrero.cant,
        archivo: (/^llavero/.test(letrero.tam) ? 'llavero-' : 'letrero-') + slug + '.3mf',
        titulo: T.nombre + ' «' + texto + '»',
        nota: T.nombre + ' «' + texto + '» · ' + tamTxt + ' · letra ' + fuenteDe(letrero.fuente).nombre.toLowerCase()
          + ' · base ' + cb.prod + ', letras ' + cl.prod + ' · ' + FORMAS_BASE[letrero.forma]
          + (letrero.argolla ? ' · con argolla' : ''),
        wa: ['Hola, quiero un ' + T.nombre.toLowerCase() + ' con nombre:', '',
             '• Texto: ' + texto,
             '• Letra: ' + fuenteDe(letrero.fuente).nombre,
             '• Base: ' + cb.nombre + ' (' + FORMAS_BASE[letrero.forma] + ')' + (letrero.argolla ? ', con argolla' : ''),
             '• Letras: ' + cl.nombre,
             '• Tamaño: ' + tamTxt,
             '• Cantidad: ' + letrero.cant],
        objetos: function () {
          return [{ nombre: 'Base - ' + cb.prod, malla: L.base, color: cb.hex, material: cb.prod },
                  { nombre: 'Letras - ' + cl.prod, malla: L.letras, color: cl.hex, material: cl.prod }];
        }
      };
    }
    var volCm3 = pieza.med.vol / 1000;
    var q = Q.cotizar(volCm3, 'pla', pieza.relleno, pieza.cant, pieza.med.caja, null, null, 0,
                      pieza.med.area, pieza.colores, null);
    /* La litofanía se imprime con capas finas (≈0.12 mm): tarda ~1.5× lo que
       el motor calcula para una pieza normal. Se cobra esa hora extra de
       máquina. Cobrar más que el motor no dispara «revisar precio» en el
       worker (solo marca lo que sale más barato). Hrvoje, 2026-12-04. */
    if (modo === 'lito') {
      var extraU = Math.round(q.horas * (LITO_LENTO - 1) * Q.config.tarifaHora);
      q = Object.assign({}, q, { horas: q.horas * LITO_LENTO, unitario: q.unitario + extraU });
      q.total = q.unitario * pieza.cant;
    }
    pieza.q = q;
    pieza.volCm3 = volCm3;
    return pieza;
  }

  function precio() {
    var c = cotizacion();
    cotActual = c;
    if (!c) { ocultarPrecio(); return; }
    resultado.classList.remove('is-hidden');
    totalEl.textContent = fmt(c.q.total);
    var h = c.q.horas * c.cant;
    detalleEl.textContent = c.cant + (c.cant === 1 ? ' pieza' : ' piezas')
      + (c.cant > 1 ? ' · ' + fmt(c.q.unitario) + ' c/u' : '')
      + ' · ' + Math.round(c.q.gramos * c.cant) + ' g de PLA · ~'
      + (h < 1 ? Math.max(5, Math.round(h * 60 / 5) * 5) + ' min' : h.toFixed(1) + ' h') + ' de impresión';
    var lineas = c.wa.concat(['', 'Precio en la página: ' + fmt(c.q.total)]);
    if (modo === 'lito') lineas.push('', 'Enseguida te mando la foto por aquí.');
    btnWa.href = 'https://wa.me/' + WHATSAPP + '?text=' + encodeURIComponent(lineas.join('\n'));
    btnPagar.disabled = false;
  }

  /* ========================================================== pagar ===
     El mismo pedido que manda el cotizador (POST /impresion): un modelo,
     su precio en centavos y lo que midió el navegador. El worker vuelve a
     medir el 3MF y marca para revisión si el precio no cuadra. */

  var dialogo = $('[data-impresion]');
  var form = dialogo && dialogo.querySelector('[data-impresion-form]');
  var DATOS_LS = 'emisha-datos-envio-v1';
  var CAMPOS = ['nombre', 'email', 'telefono', 'calle', 'colonia', 'cp', 'ciudad', 'estado', 'referencias'];
  var URL_MP = /^https:\/\/([a-z0-9-]+\.)*mercadopago\.com(\.mx)?\//;
  var envioCfg = null, envioPedido = false, pedido = null;
  function conTope(ms) {
    return (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) ? { signal: AbortSignal.timeout(ms) } : {};
  }

  function avisar(t) {
    var el = dialogo.querySelector('[data-impresion-aviso]');
    el.textContent = t || ''; el.hidden = !t;
  }
  function costoEnvio(sub) {
    if (!envioCfg || !envioCfg.centavos) return 0;
    if (envioCfg.gratis_desde_centavos && sub >= envioCfg.gratis_desde_centavos) return 0;
    return envioCfg.centavos;
  }
  function cargarEnvio() {
    if (envioPedido) return Promise.resolve(envioCfg);
    envioPedido = true;
    return fetch(API + '/envio', conTope(30000))
      .then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
      .then(function (d) { envioCfg = d; return d; })
      .catch(function () { envioPedido = false; envioCfg = null; return null; });
  }
  function pintarResumen() {
    if (!pedido) return;
    var esEnvio = form.elements.entrega.value === 'envio';
    var envio = esEnvio ? (envioCfg ? costoEnvio(pedido.subtotal) : null) : 0;
    var html = '<div><span>' + pedido.titulo + (pedido.cant > 1 ? ' × ' + pedido.cant : '') + '</span><span>'
      + fmt(pedido.subtotal / 100) + '</span></div>';
    if (esEnvio) {
      html += '<div><span>Envío</span><span>' + (envio === null ? 'Se agrega al pagar'
        : (envio === 0 ? 'Gratis' : fmt(envio / 100))) + '</span></div>';
    }
    html += '<div class="checkout__total"><span>Total</span><span>' + fmt((pedido.subtotal + (envio || 0)) / 100)
      + (envio === null ? ' + envío' : '') + '</span></div>';
    var r = dialogo.querySelector('[data-impresion-resumen]');
    r.innerHTML = html;
    r.firstChild.firstChild.textContent = pedido.titulo + (pedido.cant > 1 ? ' × ' + pedido.cant : '');
  }
  function mostrarEnvio() {
    var esEnvio = form.elements.entrega.value === 'envio';
    Array.prototype.forEach.call(dialogo.querySelectorAll('[data-envio-campo]'), function (el) {
      el.hidden = !esEnvio;
      var input = el.querySelector('input');
      if (input && input.name !== 'referencias') input.required = esEnvio;
      if (input) input.disabled = !esEnvio;
    });
    pintarResumen();
  }
  function prellenar() {
    try {
      var d = JSON.parse(localStorage.getItem(DATOS_LS));
      if (!d) return;
      CAMPOS.forEach(function (k) { var c = form.elements[k]; if (c && !c.value && d[k]) c.value = d[k]; });
    } catch (e) {}
  }
  function leerForm() {
    var d = {};
    CAMPOS.forEach(function (k) { d[k] = (form.elements[k] ? form.elements[k].value : '').trim(); });
    try { localStorage.setItem(DATOS_LS, JSON.stringify(d)); } catch (e) {}
    d.referencia = form.elements.referencia ? form.elements.referencia.value : '';
    d.referencia_detalle = form.elements.referencia_detalle ? form.elements.referencia_detalle.value.trim() : '';
    d.acepta_marketing = !!(form.elements.acepta_marketing && form.elements.acepta_marketing.checked);
    return d;
  }
  function origenWeb() {
    try { return JSON.parse(localStorage.getItem('emisha-origen-v1')) || undefined; } catch (e) { return undefined; }
  }
  function boton(txt, apagado) {
    var b = dialogo.querySelector('[data-confirmar]');
    b.textContent = txt; b.disabled = !!apagado;
  }

  function abrirPago() {
    var c = cotActual;
    if (!c || !dialogo) return;
    var unit = Math.round(c.q.unitario * 100);
    pedido = { c: c, cant: c.cant, unit: unit, subtotal: unit * c.cant, titulo: c.titulo };
    avisar(''); boton('Continuar al pago');
    prellenar(); mostrarEnvio();
    cargarEnvio().then(function (cfg) {
      var t = dialogo.querySelector('[data-envio-texto]');
      if (cfg && cfg.centavos) {
        t.textContent = fmt(cfg.centavos / 100) + ' a todo México'
          + (cfg.gratis_desde_centavos ? ', gratis desde ' + fmt(cfg.gratis_desde_centavos / 100) : '') + '.';
      }
      pintarResumen();
    });
    if (dialogo.showModal) dialogo.showModal(); else dialogo.setAttribute('open', '');
  }
  function cerrarPago() { if (dialogo.close) dialogo.close(); else dialogo.removeAttribute('open'); }

  function enviar() {
    if (!pedido) return;
    var c = pedido.c, d = leerForm(), entrega = form.elements.entrega.value;
    boton('Preparando tu modelo…', true);
    avisar('');
    hacer3MF(c.titulo, c.objetos()).then(function (blob) {
      if (blob.size > 38 * 1048576) throw new Error('grande');
      var comentario = (form.elements.comentario ? form.elements.comentario.value.trim() : '');
      var fd = new FormData();
      fd.append('datos', JSON.stringify({
        comprador: { nombre: d.nombre, email: d.email, telefono: d.telefono,
                     referencia: d.referencia, referencia_detalle: d.referencia_detalle,
                     acepta_marketing: d.acepta_marketing },
        origen_web: origenWeb(),
        entrega: entrega,
        envio: entrega === 'envio' ? { calle: d.calle, colonia: d.colonia, cp: d.cp,
                                       ciudad: d.ciudad, estado: d.estado, referencias: d.referencias } : null,
        material: 'pla',
        relleno_pct: Math.round(c.relleno * 100),
        subtotal_centavos: pedido.subtotal,
        comentario: ('Regalo personalizado: ' + c.nota + (comentario ? '\n\n' + comentario : '')).slice(0, 1000),
        piezas: [{
          nombre: c.archivo, cantidad: pedido.cant,
          unitario_centavos: pedido.unit, total_centavos: pedido.subtotal,
          volumen_cm3: +c.volCm3.toFixed(2), gramos: +c.q.gramos.toFixed(1), horas: +c.q.horas.toFixed(2),
          tamano_mm: Math.round(Math.max(c.med.caja[0], c.med.caja[1], c.med.caja[2])),
          escala: 1, secciones: 1, colores: c.colores, nota: c.nota.slice(0, 300)
        }]
      }));
      fd.append('archivo', new File([blob], c.archivo, { type: 'model/3mf' }));
      boton('Subiendo tu pedido…', true);
      var o = conTope(180000); o.method = 'POST'; o.body = fd;
      return fetch(API + '/impresion', o)
        .then(function (r) { return r.json().then(function (j) { return { status: r.status, datos: j }; }); });
    }).then(function (r) {
      if (r.status === 201 && r.datos.url_pago && URL_MP.test(String(r.datos.url_pago))) {
        try { localStorage.setItem('emisha-ultimo-pedido', r.datos.pedido_id); } catch (e) {}
        boton('Abriendo Mercado Pago…', true);
        window.location.href = r.datos.url_pago;
        return;
      }
      boton('Continuar al pago');
      if (r.status === 201) avisar('El enlace de pago que recibimos no es de Mercado Pago, así que no lo abrimos. Escríbenos por WhatsApp y te mandamos el link correcto.');
      else if (r.status === 503) avisar('El pago en línea no está disponible en este momento. Pídelo por WhatsApp y te mandamos un link de pago.');
      else avisar((r.datos && r.datos.error) || 'No se pudo iniciar el pago. Inténtalo de nuevo.');
    }).catch(function (err) {
      boton('Continuar al pago');
      avisar(err && err.message === 'grande'
        ? 'El modelo quedó demasiado pesado para subirlo. Pídelo por WhatsApp y lo armamos nosotros.'
        : (err && err.name === 'TimeoutError'
          ? 'La subida tardó demasiado y la cortamos. Inténtalo de nuevo con mejor conexión, o pídelo por WhatsApp.'
          : 'No pudimos mandar tu pedido. Revisa tu conexión e inténtalo de nuevo, o pídelo por WhatsApp.'));
    });
  }

  /* Código postal → ciudad, estado y colonias (igual que el cotizador). */
  function buscarCp() {
    var cpEl = form.elements.cp, codigo = (cpEl.value || '').trim(), aviso = dialogo.querySelector('[data-cp-aviso]');
    function decir(t) { aviso.textContent = t || ''; aviso.hidden = !t; }
    if (!/^[0-9]{5}$/.test(codigo) || codigo === buscarCp.ultimo) return;
    buscarCp.ultimo = codigo;
    decir('Buscando…');
    fetch(API + '/cp?codigo=' + codigo, conTope(30000))
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, datos: j }; }); })
      .then(function (r) {
        var lista = $('#im-colonias');
        lista.innerHTML = '';
        if (!r.ok) { decir('No encontramos ese código postal. Escribe los datos a mano.'); return; }
        form.elements.ciudad.value = r.datos.municipio;
        form.elements.estado.value = r.datos.estado;
        var col = r.datos.colonias || [];
        col.forEach(function (c) { var o = document.createElement('option'); o.value = c; lista.appendChild(o); });
        if (col.length === 1) form.elements.colonia.value = col[0];
        decir(r.datos.municipio + ', ' + r.datos.estado + (col.length > 1 ? ' · elige tu colonia' : ''));
      })
      .catch(function () { buscarCp.ultimo = ''; decir('No pudimos consultar el código postal. Escribe los datos a mano.'); });
  }

  if (dialogo && form) {
    btnPagar.addEventListener('click', abrirPago);
    form.addEventListener('submit', function (e) { e.preventDefault(); enviar(); });
    dialogo.querySelector('[data-cerrar]').addEventListener('click', cerrarPago);
    form.addEventListener('change', function (e) {
      if (e.target.name === 'entrega') mostrarEnvio();
      if (e.target.name === 'referencia') {
        var caja = form.querySelector('[data-referencia-detalle]');
        if (caja) caja.hidden = !(e.target.value === 'otro' || e.target.value === 'recomendacion');
      }
    });
    form.elements.cp.addEventListener('input', buscarCp);
    form.elements.cp.addEventListener('blur', buscarCp);
  }

  /* ======================================================= arranque === */

  if (!Q) {
    errorLito('No se pudo cargar el cotizador. Recarga la página o pídelo por WhatsApp.');
  }
  cargarFuentes().then(function () {
    if (modo === 'letrero') rehacerLetrero();
  });
  if (/^#letrero/.test(location.hash) || /[?&]modo=letrero/.test(location.search)) elegirModo('letrero');

  /* Gancho de pruebas (como __emishaQuote): no lo usa la interfaz. */
  window.__emishaRegalos = {
    lito: lito, letrero: letrero, medir: medir, cerrada: cerrada, sopa: sopa,
    hacer3MF: hacer3MF, rehacerLito: rehacerLito, rehacerLetrero: rehacerLetrero,
    cotizacion: cotizacion, elegirModo: elegirModo,
    cargarFotoCanvas: function (c) {
      lito.foto = c; lito.zoom = 1; lito.cx = c.width / 2; lito.cy = c.height / 2;
      litoEls.editor.classList.remove('is-hidden');
      litoEls.zona.classList.add('rg-subir--lista');
      rehacerLito(); dibujarRecorte(); dibujarLuz();
    }
  };
})();
