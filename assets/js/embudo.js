/* ==========================================================================
   Emisha — embudo de la calculadora y el cotizador (2026-11-29)
   Hasta qué paso llega cada visita, igual que el de /reparacion/ (ese vive en
   reparacion.js). Anónimo: un id al azar por carga de página y el nombre del
   paso; nada de archivos, nombres ni correos. Se ve en citas /admin/embudo.
   Uso: <script src="/assets/js/embudo.js" data-embudo="calculadora" defer>
   ========================================================================== */
(function () {
  'use strict';
  var yo = document.currentScript;
  var pagina = yo && yo.dataset ? yo.dataset.embudo : '';
  if (!pagina) return;
  var API = (/^(localhost|127\.0\.0\.1)$/.test(location.hostname)) ? 'http://localhost:8787' : 'https://citas.emisha.com.mx';
  var sesion = Math.random().toString(36).slice(2, 12) + Date.now().toString(36);
  var mandados = {};
  function paso(nombre) {
    if (mandados[nombre]) return;
    mandados[nombre] = true;
    try {
      var cuerpo = JSON.stringify({ g: pagina, s: sesion, p: nombre, d: '' });
      if (navigator.sendBeacon) navigator.sendBeacon(API + '/embudo', new Blob([cuerpo], { type: 'text/plain' }));
      else fetch(API + '/embudo', { method: 'POST', body: cuerpo, keepalive: true, headers: { 'Content-Type': 'text/plain' } });
    } catch (e) { /* sin red: no pasa nada */ }
  }
  paso('vista');

  if (pagina === 'calculadora') {
    // «usa» = movió algún número; los clics dicen a dónde se fue después.
    document.addEventListener('input', function (e) {
      if (e.target && /^calc-/.test(e.target.id || '')) paso('usa');
    });
    document.addEventListener('click', function (e) {
      var a = e.target.closest && e.target.closest('a[href]');
      if (!a) return;
      var h = a.getAttribute('href') || '';
      if (/^\/cotizador\//.test(h)) paso('clic_cotizador');
      else if (/^\/filamentos\//.test(h)) paso('clic_filamento');
    });
  }

  if (pagina === 'cotizador') {
    // «archivo» = subió o soltó un modelo; «pagar» = picó «Continuar al pago».
    document.addEventListener('change', function (e) {
      if (e.target && e.target.type === 'file' && e.target.files && e.target.files.length) paso('archivo');
    });
    document.addEventListener('drop', function (e) {
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) paso('archivo');
    }, true);
    document.addEventListener('click', function (e) {
      if (e.target.closest && e.target.closest('[data-confirmar]')) paso('pagar');
    }, true);
    // Viene de la calculadora (botón «Subir mi archivo»).
    if (/[?&]desde=calculadora/.test(location.search)) paso('de_calculadora');
  }
})();
