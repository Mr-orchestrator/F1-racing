// ─────────────────────────────────────────────────────────────────────────────
// Racing F1 — Tealium iQ Extension: RF1 Consent → utag.link / utag.view
//
// Scope:  DOM Ready  (runs once per page, before tags fire)
// Place:  Extensions > Add Extension > Advanced Javascript Code
//
// What it does:
//   1. Reads rf1_consent_* cookies immediately and stamps utag_data
//   2. Fires utag.view with consent flags on page load
//   3. Listens (event delegation) for rf1:consent CustomEvent and fires
//      utag.link on every consent interaction (accept / save / deny)
// ─────────────────────────────────────────────────────────────────────────────

(function () {

  // ── 1. Cookie reader ───────────────────────────────────────────────────────
  var PREFIX = 'rf1_consent_';

  function readConsentCookies() {
    var result = {
      consent_necessary:  null,
      consent_analytics:  null,
      consent_marketing:  null,
      consent_functional: null,
      consent_ts:         null,
      consent_source:     'rf1-first-party'
    };

    document.cookie.split(';').forEach(function (pair) {
      var trimmed = pair.trim();
      if (trimmed.indexOf(PREFIX) !== 0) return;
      var key   = trimmed.substring(PREFIX.length, trimmed.indexOf('='));
      var value = trimmed.substring(trimmed.indexOf('=') + 1);
      if (key === 'necessary')  result.consent_necessary  = value;
      if (key === 'analytics')  result.consent_analytics  = value;
      if (key === 'marketing')  result.consent_marketing  = value;
      if (key === 'functional') result.consent_functional = value;
      if (key === 'ts')         result.consent_ts         = value;
    });

    return result;
  }

  // ── 2. Determine consent action label from detail ──────────────────────────
  function resolveAction(detail) {
    var a = detail.analytics  ? 1 : 0;
    var m = detail.marketing  ? 1 : 0;
    var f = detail.functional ? 1 : 0;
    if (a && m && f) return 'accept_all';
    if (!a && !m && !f) return 'reject_all';
    return 'save_preferences';
  }

  // ── 3. Stamp utag_data with current cookie values ─────────────────────────
  function stampUtagData(cookies) {
    window.utag_data = window.utag_data || {};
    Object.keys(cookies).forEach(function (k) {
      if (cookies[k] !== null) window.utag_data[k] = cookies[k];
    });
    // Boolean convenience flags for data layer consumers
    window.utag_data.consent_given =
      cookies.consent_necessary === '1' ? 'true' : 'false';
  }

  // ── 4. Fire utag.link (interaction event) ─────────────────────────────────
  function fireConsentLink(detail, cookies) {
    var payload = {
      // Event identity
      tealium_event:      'consent_update',
      event_category:     'consent',
      event_action:       resolveAction(detail),
      event_label:        'rf1_consent_banner',

      // Consent flags from the event detail (source of truth at fire time)
      consent_necessary:  detail.necessary  ? '1' : '0',
      consent_analytics:  detail.analytics  ? '1' : '0',
      consent_marketing:  detail.marketing  ? '1' : '0',
      consent_functional: detail.functional ? '1' : '0',
      consent_ts:         String(detail.ts || ''),
      consent_source:     'rf1-first-party',

      // Cookie verification (should match detail)
      consent_cookie_necessary:  cookies.consent_necessary,
      consent_cookie_analytics:  cookies.consent_analytics,
      consent_cookie_marketing:  cookies.consent_marketing,
      consent_cookie_functional: cookies.consent_functional
    };

    if (window.utag && typeof window.utag.link === 'function') {
      utag.link(payload);
    } else {
      // utag not yet loaded — queue for when it is
      window._rf1ConsentQueue = window._rf1ConsentQueue || [];
      window._rf1ConsentQueue.push({ type: 'link', data: payload });
    }
  }

  // ── 5. Fire utag.view (page-load consent state) ───────────────────────────
  function fireConsentView(cookies) {
    // Only fire if consent has been given (cookies exist)
    if (cookies.consent_necessary !== '1') return;

    var payload = Object.assign({}, window.utag_data || {}, {
      tealium_event:      'consent_pageview',
      consent_necessary:  cookies.consent_necessary,
      consent_analytics:  cookies.consent_analytics,
      consent_marketing:  cookies.consent_marketing,
      consent_functional: cookies.consent_functional,
      consent_ts:         cookies.consent_ts,
      consent_source:     'rf1-first-party'
    });

    if (window.utag && typeof window.utag.view === 'function') {
      utag.view(payload);
    } else {
      window._rf1ConsentQueue = window._rf1ConsentQueue || [];
      window._rf1ConsentQueue.push({ type: 'view', data: payload });
    }
  }

  // ── 6. Drain queue once utag is available ─────────────────────────────────
  function drainQueue() {
    var q = window._rf1ConsentQueue;
    if (!q || !q.length) return;
    if (!window.utag) return;
    while (q.length) {
      var item = q.shift();
      if (item.type === 'link' && typeof utag.link === 'function') utag.link(item.data);
      if (item.type === 'view' && typeof utag.view === 'function') utag.view(item.data);
    }
  }

  // ── 7. Event delegation — listen on window for rf1:consent ───────────────
  //       Using capture:true so it fires even if a child stops propagation
  window.addEventListener('rf1:consent', function (e) {
    var detail  = e.detail || {};
    var cookies = readConsentCookies();     // re-read after consent.js has written them

    stampUtagData(cookies);
    fireConsentLink(detail, cookies);
    drainQueue();
  }, true);

  // ── 8. On page load — read existing cookies and fire view ─────────────────
  var existingCookies = readConsentCookies();
  stampUtagData(existingCookies);

  // If utag is already loaded (e.g. this extension runs after utag.js)
  if (existingCookies.consent_necessary === '1') {
    if (window.utag && typeof window.utag.view === 'function') {
      fireConsentView(existingCookies);
    } else {
      // utag loads after this extension — wait for it
      var _origUtag = Object.getOwnPropertyDescriptor(window, 'utag');
      Object.defineProperty(window, 'utag', {
        configurable: true,
        enumerable:   true,
        get: function () { return _origUtag ? _origUtag.get && _origUtag.get() : undefined; },
        set: function (v) {
          // Restore normal property then drain queue
          Object.defineProperty(window, 'utag', { value: v, writable: true, configurable: true });
          setTimeout(function () {
            fireConsentView(existingCookies);
            drainQueue();
          }, 50);
        }
      });
    }
  }

})();
