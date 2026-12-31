/* Emisha — página de gracias: estado del pedido tras volver de Mercado Pago.
   El folio viene en ?pedido= (o del localStorage como respaldo). El estado
   real lo dicta el worker; mientras el webhook de MP no llegue, el pedido
   sigue "pending" y aquí se reintenta unos segundos antes de rendirse.

   Sirve para cuatro tipos de pedido (p.tipo): 'tienda' (piezas del catálogo,
   con envío), 'ag' (refacciones que surte el mayorista, sin apartado porque
   no son de esta bodega), 'impresion' (archivos del cotizador) y 'link'
   (cobro armado por el taller), más 'recoleccion' (la guía para mandarnos
   una impresora a reparar: el taller la compra y aquí sale el PDF). Cambian
   los textos y el desglose; el flujo es el mismo. */
(function () {
  'use strict';

  var API = (/^(localhost|127\.0\.0\.1)$/.test(location.hostname))
    ? 'http://localhost:8787'
    : 'https://emisha-checkout.matosic-hrvoje.workers.dev';

  var caja = document.querySelector('[data-pedido]');
  if (!caja) return;

  var params = new URLSearchParams(window.location.search);
  var folio = params.get('pedido');
  if (!folio) {
    try { folio = localStorage.getItem('emisha-ultimo-pedido'); } catch (e) {}
  }

  var mxn = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' });
  var intentos = 0;

  function pintar(titulo, cuerpo) {
    caja.querySelector('[data-pedido-titulo]').textContent = titulo;
    caja.querySelector('[data-pedido-cuerpo]').innerHTML = cuerpo;
  }

  function lineasHtml(pedido) {
    var filas;
    var detalle = pedido.detalle || {};
    if (pedido.tipo === 'impresion') {
      filas = (detalle.piezas || []).map(function (x) {
        return '<tr><td>' + escapar(x.nombre) + '</td><td>' + x.cantidad + '</td><td>' +
          mxn.format(x.total_centavos / 100) + '</td></tr>';
      }).join('');
    } else if (pedido.tipo === 'link' || pedido.tipo === 'recoleccion') {
      filas = '<tr><td colspan="2">' + escapar(detalle.concepto || 'Pago a Emisha') + '</td><td>' +
        mxn.format(pedido.total_centavos / 100) + '</td></tr>';
    } else {
      filas = (pedido.lineas || []).map(function (l) {
        return '<tr><td>' + escapar(String(l.sku || '').replace(/^AG-/, '')) + '</td><td>' + l.quantity + '</td><td>' +
          mxn.format(l.unit_price_cents * l.quantity / 100) + '</td></tr>';
      }).join('');
    }
    // Pedidos previos al envío con tarifa no traen desglose: sin fila.
    var envio = pedido.envio;
    var filaEnvio = '';
    if (pedido.entrega === 'taller') {
      filaEnvio = '<tr><th scope="row" colspan="2">Entrega</th><td>Recoges en el taller</td></tr>';
    } else if (pedido.tipo !== 'link' && pedido.tipo !== 'recoleccion' && envio && typeof envio.centavos === 'number') {
      filaEnvio = '<tr><th scope="row" colspan="2">Envío</th><td>' +
        (envio.centavos === 0 ? 'Gratis' : mxn.format(envio.centavos / 100)) + '</td></tr>';
    }
    var direccion = '';
    if (envio && envio.direccion) {
      var d = envio.direccion;
      direccion = '<p class="muted" style="margin-top:14px">' +
        (pedido.tipo === 'recoleccion' ? 'La guía sale de: '
          : (pedido.guia ? 'Tu paquete va en camino a: ' : 'Enviaremos tu paquete a: ')) +
        escapar([d.calle, d.colonia, 'CP ' + d.cp, d.ciudad, d.estado].filter(Boolean).join(', ')) + '.</p>';
    }
    // En cuanto el taller genera la guía, el cliente ve su número de rastreo
    // aquí sin que nadie se lo tenga que mandar.
    if (pedido.guia && pedido.guia.tracking) {
      var g = pedido.guia;
      direccion += '<p class="muted" style="margin-top:10px">Guía de ' + escapar(g.paqueteria || 'tu paquetería') +
        ': ' + (enlaceSeguro(g.tracking_url)
          ? '<a href="' + escapar(enlaceSeguro(g.tracking_url)) + '" target="_blank" rel="noopener">' + escapar(g.tracking) + '</a>'
          : '<strong>' + escapar(g.tracking) + '</strong>') + '.</p>';
    }
    if (pedido.tipo === 'impresion' && (detalle.material || detalle.relleno_pct)) {
      direccion += '<p class="muted" style="margin-top:10px">Material: ' + escapar(detalle.material || '') +
        (detalle.relleno_pct ? ' · relleno ' + (Number(detalle.relleno_pct) || 0) + ' %' : '') + '.</p>';
    }
    var cabecera = (pedido.tipo === 'link' || pedido.tipo === 'recoleccion') ? 'Concepto' : (pedido.tipo === 'impresion' ? 'Modelo' : 'Pieza');
    return '<div class="table-scroll"><table class="specs">' +
      '<thead><tr><th scope="col">' + cabecera + '</th><th scope="col">Cantidad</th><th scope="col">Importe</th></tr></thead>' +
      '<tbody>' + filas + filaEnvio +
      '<tr><th scope="row" colspan="2">Total</th><td><strong>' +
      mxn.format(pedido.total_centavos / 100) + '</strong></td></tr></tbody></table></div>' + direccion +
      '<p class="muted" style="font-size:.86rem;margin-top:14px">Folio: ' + escapar(pedido.pedido_id) + '</p>';
  }

  // También las comillas: escapar() se usa dentro de href="…".
  function escapar(s) {
    return (s == null ? '' : String(s)).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // Solo enlaces https (rastreo de la paquetería, PDF de la guía): nada de
  // javascript: ni data: aunque el worker devolviera algo raro. (http solo
  // contra el worker local de pruebas.)
  function enlaceSeguro(u) {
    return /^(https:\/\/|http:\/\/(localhost|127\.0\.0\.1)[:\/])/i.test(String(u || '')) ? String(u) : '';
  }

  // Reseñas de Clientes en Google: Google ofrece (en su propia ventana) mandar
  // una encuesta después de la entrega. Solo compras de la tienda con correo.
  function resenasGoogle(p) {
    if (!p.correo || window.__resenasGoogle) return;
    window.__resenasGoogle = true;
    var dias = p.entrega === 'taller' ? 3 : 7;
    var f = new Date(Date.now() + dias * 864e5);
    var fecha = f.getFullYear() + '-' + ('0' + (f.getMonth() + 1)).slice(-2) + '-' + ('0' + f.getDate()).slice(-2);
    window.renderOptIn = function () {
      window.gapi.load('surveyoptin', function () {
        window.gapi.surveyoptin.render({
          merchant_id: 5896473562,
          order_id: p.pedido_id,
          email: p.correo,
          delivery_country: 'MX',
          estimated_delivery_date: fecha
        });
      });
    };
    var s = document.createElement('script');
    s.src = 'https://apis.google.com/js/platform.js?onload=renderOptIn';
    s.async = true;
    document.head.appendChild(s);
  }

  function consultar() {
    fetch(API + '/pedido/' + encodeURIComponent(folio))
      .then(function (r) {
        if (r.status === 404) throw new Error('404');
        // Un 5xx (D1 o Mercado Pago con hipo) NO es «no se hizo ningún cargo»:
        // antes un {error} sin estado caía en la rama de pago fallido.
        if (!r.ok) throw new Error('reintentar');
        return r.json();
      })
      .then(function (p) {
        if (!p || typeof p.estado !== 'string') throw new Error('reintentar');
        if (p.estado === 'paid') {
          var cuerpo;
          if (p.tipo === 'impresion') {
            cuerpo = '<p>Tu pago quedó confirmado y ya tenemos tus archivos. Revisamos el modelo, ' +
              'lo imprimimos y te avisamos por WhatsApp o correo cuando esté listo' +
              (p.entrega === 'envio' ? ' y salga tu paquete.' : ' para que pases por él.') +
              ' Si al revisar el archivo el precio real cambiara, te escribimos antes de imprimir.</p>';
          } else if (p.tipo === 'link') {
            cuerpo = '<p>Tu pago quedó confirmado. Te escribimos por WhatsApp o correo con el ' +
              'siguiente paso.</p>';
          } else if (p.tipo === 'recoleccion') {
            cuerpo = p.guia && enlaceSeguro(p.guia.pdf)
              ? '<p>Tu guía está lista. Imprímela, pégala en la caja y entrégala en una sucursal de ' +
                escapar(p.guia.paqueteria || 'la paquetería') + '. También te la mandamos por correo.</p>' +
                '<p><a class="btn btn--accent" href="' + escapar(enlaceSeguro(p.guia.pdf)) + '" target="_blank" rel="noopener">Descargar mi guía (PDF)</a></p>'
              : '<p>Tu pago quedó confirmado. Generamos tu guía y te la mandamos por correo el mismo día ' +
                'hábil (si pagaste en la noche o en fin de semana, el siguiente). También aparece aquí, en esta misma página.</p>';
            cuerpo += '<p>Mientras, revisa <a href="/reparacion/envio/#empaque">cómo empacar tu impresora</a>. ' +
              'Cuando llegue al taller te escribimos por WhatsApp.</p>';
          } else if (p.tipo === 'ag') {
            cuerpo = '<p>Tu pago quedó confirmado. Estas piezas las surte nuestro proveedor, ' +
              'así que las pedimos hoy mismo y te escribimos por correo con la guía en cuanto ' +
              'salgan. Si algo no estuviera disponible, te avisamos y te devolvemos tu dinero.</p>';
          } else {
            cuerpo = '<p>Tu pago quedó confirmado y tus piezas ya están apartadas. Te escribimos por ' +
              'correo con la guía de envío en cuanto salga tu paquete.</p>';
          }
          // El título va con textContent: el nombre va tal cual, sin escapar.
          pintar('¡Gracias' + (p.tipo === 'tienda' || p.tipo === 'ag' ? ' por tu compra' : '') +
            (p.nombre ? ', ' + p.nombre : '') + '!', cuerpo + lineasHtml(p));
          resenasGoogle(p);
          return;
        }
        if (p.estado === 'pending') {
          // MP a veces tarda unos segundos en avisar. Reintentar con calma.
          if (intentos++ < 12) {
            pintar('Confirmando tu pago…',
              '<p>Estamos esperando la confirmación de Mercado Pago. Esta página se ' +
              'actualiza sola; no hace falta recargar.</p>');
            setTimeout(consultar, 5000);
          } else {
            pintar('Tu pago sigue en proceso',
              '<p>Mercado Pago aún no nos confirma el resultado. Si ya pagaste, no te ' +
              'preocupes: en cuanto llegue la confirmación ' +
              (p.tipo === 'tienda' ? 'apartamos tus piezas y ' : '') +
              (p.tipo === 'ag' ? 'pedimos tus piezas al proveedor y ' : '') +
              'te avisamos por correo. Si algo sale mal, escríbenos por WhatsApp al ' +
              '<a href="https://wa.me/525575639255" target="_blank" rel="noopener">+52 55 7563 9255</a> con tu folio.</p>' +
              '<p class="muted" style="font-size:.86rem">Folio: ' + escapar(folio) + '</p>');
          }
          return;
        }
        // Un pago que sí se cobró y luego se devolvió (o se disputó en el banco):
        // no es «no se hizo ningún cargo».
        if (p.estado === 'reembolsado' || p.estado === 'contracargo') {
          pintar(p.estado === 'reembolsado' ? 'Tu pago fue devuelto' : 'Tu pago está en aclaración',
            '<p>' + (p.estado === 'reembolsado'
              ? 'Mercado Pago te devolvió el pago de este pedido. Según tu banco, el reembolso tarda unos días en verse.'
              : 'Tu banco abrió una aclaración por este pago. La estamos revisando con Mercado Pago.') +
            ' Dudas: <a href="https://wa.me/525575639255" target="_blank" rel="noopener">WhatsApp</a> con tu folio.</p>' +
            '<p class="muted" style="font-size:.86rem">Folio: ' + escapar(folio) + '</p>');
          return;
        }
        // released / failed
        if (p.tipo === 'impresion') {
          pintar('El pago no se completó',
            '<p>No se hizo ningún cargo. Puedes volver a cotizar y pagar cuando gustes, o ' +
            'pedirnos la impresión por <a href="https://wa.me/525575639255" target="_blank" rel="noopener">WhatsApp</a>.</p>' +
            '<p><a class="btn btn--primary" href="/cotizador/">Volver al cotizador</a></p>');
        } else if (p.tipo === 'recoleccion') {
          pintar('El pago no se completó',
            '<p>No se hizo ningún cargo. Puedes volver a cotizar tu guía cuando gustes.</p>' +
            '<p><a class="btn btn--primary" href="/reparacion/envio/">Volver a cotizar</a></p>');
        } else if (p.tipo === 'link') {
          pintar('El pago no se completó',
            '<p>No se hizo ningún cargo. Escríbenos por ' +
            '<a href="https://wa.me/525575639255" target="_blank" rel="noopener">WhatsApp</a> ' +
            'y te mandamos un link nuevo.</p>');
        } else {
          pintar('El pago no se completó',
            '<p>No se hizo ningún cargo y las piezas volvieron al inventario. Puedes ' +
            'intentarlo de nuevo cuando gustes.</p>' +
            '<p><a class="btn btn--primary" href="/#tienda">Volver a la tienda</a></p>');
        }
      })
      .catch(function (e) {
        // Red caída o error del servidor: se reintenta con el mismo tope que
        // la espera de Mercado Pago, y al final se dice la verdad (no sabemos).
        if (!(e && e.message === '404')) {
          if (intentos++ < 12) {
            pintar('Confirmando tu pago…',
              '<p>Estamos consultando tu pedido. Esta página se actualiza sola; no hace falta recargar.</p>');
            setTimeout(consultar, 5000);
            return;
          }
          pintar('No pudimos confirmar tu pedido todavía',
            '<p>No logramos consultar tu pedido en este momento. Si ya pagaste, tu pago está seguro: ' +
            'no vuelvas a pagar. Recarga esta página en unos minutos o escríbenos por ' +
            '<a href="https://wa.me/525575639255" target="_blank" rel="noopener">WhatsApp</a> con tu folio.</p>' +
            '<p class="muted" style="font-size:.86rem">Folio: ' + escapar(folio) + '</p>');
          return;
        }
        pintar('No encontramos ese pedido',
          '<p>Revisa que el enlace esté completo. Si pagaste y ves este mensaje, ' +
          'escríbenos por <a href="https://wa.me/525575639255" target="_blank" rel="noopener">WhatsApp</a> ' +
          'y lo resolvemos.</p>');
      });
  }

  if (folio) {
    consultar();
  } else {
    pintar('No hay pedido que mostrar',
      '<p>Parece que llegaste aquí sin un pedido en curso. La tienda está en ' +
      '<a href="/#tienda">emisha.com.mx</a>.</p>');
  }
})();
