/* Cloudflare Turnstile (el «no soy robot» invisible) para los formularios
   públicos que mandan correo: cita, mantenimiento, factura, renta y Giga.
   Auditoría 9 dic 2026: sin esto, un script podía llenar las citas del día y
   gastarse los 100 correos diarios de Resend. El reto corre en segundo plano
   mientras la persona llena el formulario; solo pide un clic si Cloudflare
   duda. El token va en el campo `cf-turnstile-response` (FormData lo toma
   solo; en JSON lo agrega quien llama) y citas lo verifica.

   Uso: emishaTurnstile.preparar(form) al cargar;
        emishaTurnstile.token(form).then(t => …enviar…);
        emishaTurnstile.reiniciar(form) después de cada envío (un token = un uso). */
(function () {
  var SITEKEY = '0x4AAAAAAGomyKUsGpeFwGMC';
  var cargando = null;

  function cargar() {
    if (window.turnstile) return Promise.resolve();
    if (cargando) return cargando;
    cargando = new Promise(function (ok, mal) {
      window.__emishaTsListo = function () { ok(); };
      var s = document.createElement('script');
      s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?onload=__emishaTsListo&render=explicit';
      s.async = true;
      s.onerror = function () { cargando = null; mal(new Error('turnstile no cargó')); };
      document.head.appendChild(s);
    });
    return cargando;
  }

  function preparar(form) {
    if (!form) return Promise.reject(new Error('sin formulario'));
    if (form.__ts) return Promise.resolve(form.__ts);
    return cargar().then(function () {
      if (form.__ts) return form.__ts;
      var caja = document.createElement('div');
      caja.className = 'ts-caja';
      caja.style.margin = '12px 0';
      var boton = form.querySelector('[type=submit]');
      if (boton && boton.parentNode) boton.parentNode.insertBefore(caja, boton);
      else form.appendChild(caja);
      var st = { token: '', esperas: [] };
      function avisar(t) { st.esperas.splice(0).forEach(function (f) { f(t); }); }
      st.id = window.turnstile.render(caja, {
        sitekey: SITEKEY,
        appearance: 'interaction-only',
        language: 'es',
        callback: function (t) { st.token = t; avisar(t); },
        'expired-callback': function () { st.token = ''; },
        'error-callback': function () { st.token = ''; avisar(''); return true; }
      });
      form.__ts = st;
      return st;
    });
  }

  // Promesa con el token ('' si Turnstile no cargó o tardó más de 15 s;
  // entonces citas decide).
  function token(form) {
    return preparar(form).then(function (st) {
      if (st.token) return st.token;
      return new Promise(function (ok) {
        st.esperas.push(ok);
        setTimeout(function () { ok(st.token || ''); }, 15000);
      });
    }).catch(function () { return ''; });
  }

  function reiniciar(form) {
    var st = form && form.__ts;
    if (!st || !window.turnstile) return;
    st.token = '';
    try { window.turnstile.reset(st.id); } catch (e) { /* ya no existe */ }
  }

  // Pone el token en un cuerpo JSON y, al resolverse, deja el widget listo
  // para el siguiente envío (un token sirve una sola vez).
  function agregar(form, cuerpo) {
    return token(form).then(function (t) {
      if (t) cuerpo['cf-turnstile-response'] = t;
      setTimeout(function () { reiniciar(form); }, 0);
      return cuerpo;
    });
  }

  window.emishaTurnstile = { preparar: preparar, token: token, reiniciar: reiniciar, agregar: agregar };
})();
