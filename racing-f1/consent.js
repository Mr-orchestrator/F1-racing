/**
 * Racing F1 — First-Party Consent Manager
 * Stores consent in first-party cookies + localStorage.
 * Fires a 'rf1:consent' CustomEvent so Tealium / other scripts
 * can gate themselves on the user's choice.
 *
 * Cookie names (all first-party, SameSite=Strict):
 *   rf1_consent_necessary   = "1"  (always 1)
 *   rf1_consent_analytics   = "1" | "0"
 *   rf1_consent_marketing   = "1" | "0"
 *   rf1_consent_functional  = "1" | "0"
 *   rf1_consent_ts          = unix-timestamp of last choice
 */

(function () {
  'use strict';

  /* ── constants ───────────────────────────────────────────── */
  var COOKIE_PREFIX  = 'rf1_consent_';
  var LS_KEY         = 'rf1_consent';
  var EXPIRY_DAYS    = 365;
  var BANNER_ID      = 'rf1-consent-banner';
  var OVERLAY_ID     = 'rf1-consent-overlay';

  /* ── helpers ─────────────────────────────────────────────── */
  function setCookie(name, value) {
    var d = new Date();
    d.setTime(d.getTime() + EXPIRY_DAYS * 86400000);
    document.cookie = COOKIE_PREFIX + name + '=' + value
      + '; expires=' + d.toUTCString()
      + '; path=/'
      + '; SameSite=Strict';
      // Note: Secure flag is added automatically by Cloudflare/HTTPS
  }

  function getCookie(name) {
    var key = COOKIE_PREFIX + name + '=';
    var parts = document.cookie.split(';');
    for (var i = 0; i < parts.length; i++) {
      var c = parts[i].trim();
      if (c.indexOf(key) === 0) return c.substring(key.length);
    }
    return null;
  }

  function saveConsent(prefs) {
    prefs.necessary = true;
    prefs.ts = Math.floor(Date.now() / 1000);

    setCookie('necessary',  '1');
    setCookie('analytics',  prefs.analytics  ? '1' : '0');
    setCookie('marketing',  prefs.marketing  ? '1' : '0');
    setCookie('functional', prefs.functional ? '1' : '0');
    setCookie('ts',         String(prefs.ts));

    try {
      localStorage.setItem(LS_KEY, JSON.stringify(prefs));
    } catch (e) {}

    // Fire event so Tealium bridge and other scripts can react
    try {
      var ev = new CustomEvent('rf1:consent', { detail: prefs, bubbles: true });
      window.dispatchEvent(ev);
    } catch (e) {}

    // Release Tealium if loaded
    releaseTealium(prefs);
  }

  function loadConsent() {
    // Check cookie first (most authoritative)
    if (getCookie('necessary') === '1') {
      return {
        necessary:  true,
        analytics:  getCookie('analytics')  === '1',
        marketing:  getCookie('marketing')  === '1',
        functional: getCookie('functional') === '1',
        ts: parseInt(getCookie('ts') || '0', 10)
      };
    }
    // Fall back to localStorage
    try {
      var raw = localStorage.getItem(LS_KEY);
      if (raw) return JSON.parse(raw);
    } catch (e) {}
    return null;
  }

  function releaseTealium(prefs) {
    var utag = window.utag;
    if (!utag || !utag.cfg) return;
    if (utag.cfg.noload === false) return; // already released
    utag.cfg.noload = false;
    var base = window.utag_data || {};
    base.consent_necessary  = '1';
    base.consent_analytics  = prefs.analytics  ? '1' : '0';
    base.consent_marketing  = prefs.marketing  ? '1' : '0';
    base.consent_functional = prefs.functional ? '1' : '0';
    base.consent_source     = 'rf1-first-party';
    try { utag.view(base); } catch (e) {}
  }

  /* ── banner HTML ─────────────────────────────────────────── */
  var CSS = [
    '#rf1-consent-overlay{position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:99998;backdrop-filter:blur(2px);}',
    '#rf1-consent-banner{',
      'position:fixed;bottom:0;left:0;right:0;z-index:99999;',
      'background:#111;color:#f0f0f0;',
      'border-top:2px solid #e10600;',
      'font-family:"Rajdhani",system-ui,sans-serif;font-size:15px;line-height:1.5;',
      'box-shadow:0 -4px 40px rgba(0,0,0,.7);',
      'animation:rf1-slide-up .3s ease;',
    '}',
    '@keyframes rf1-slide-up{from{transform:translateY(100%);}to{transform:translateY(0);}}',
    '.rf1-cb-inner{max-width:1100px;margin:0 auto;padding:20px 24px;}',
    '.rf1-cb-row1{display:flex;align-items:flex-start;gap:20px;flex-wrap:wrap;}',
    '.rf1-cb-text{flex:1;min-width:200px;}',
    '.rf1-cb-text strong{font-family:"Orbitron",sans-serif;font-size:.8rem;letter-spacing:1px;color:#fff;display:block;margin-bottom:4px;}',
    '.rf1-cb-text p{color:#aaa;font-size:.9rem;margin:0;}',
    '.rf1-cb-text a{color:#e10600;text-decoration:none;}',
    '.rf1-cb-text a:hover{text-decoration:underline;}',
    '.rf1-cb-btns{display:flex;gap:10px;flex-wrap:wrap;align-items:center;flex-shrink:0;}',
    '.rf1-btn{padding:10px 22px;border-radius:6px;font-family:"Orbitron",sans-serif;font-size:.7rem;font-weight:700;letter-spacing:.5px;text-transform:uppercase;cursor:pointer;border:none;transition:opacity .15s,transform .1s;white-space:nowrap;}',
    '.rf1-btn:hover{opacity:.85;transform:translateY(-1px);}',
    '.rf1-btn-accept{background:#e10600;color:#fff;}',
    '.rf1-btn-manage{background:transparent;color:#f0f0f0;border:1px solid #333;}',
    '.rf1-btn-deny{background:transparent;color:#888;border:1px solid #222;font-size:.65rem;}',
    /* Manage panel */
    '.rf1-cb-manage{display:none;border-top:1px solid #222;margin-top:16px;padding-top:16px;}',
    '.rf1-cb-manage.open{display:block;}',
    '.rf1-toggles{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:12px;margin-bottom:16px;}',
    '.rf1-toggle-row{display:flex;align-items:center;justify-content:space-between;background:#181818;border:1px solid #222;border-radius:8px;padding:12px 14px;}',
    '.rf1-toggle-label{font-size:.85rem;}',
    '.rf1-toggle-label strong{display:block;margin-bottom:2px;}',
    '.rf1-toggle-label span{color:#666;font-size:.78rem;}',
    '.rf1-switch{position:relative;width:42px;height:24px;flex-shrink:0;margin-left:12px;}',
    '.rf1-switch input{opacity:0;width:0;height:0;}',
    '.rf1-slider{position:absolute;inset:0;background:#333;border-radius:24px;cursor:pointer;transition:.2s;}',
    '.rf1-slider:before{content:"";position:absolute;width:18px;height:18px;left:3px;bottom:3px;background:#666;border-radius:50%;transition:.2s;}',
    'input:checked+.rf1-slider{background:#e10600;}',
    'input:checked+.rf1-slider:before{transform:translateX(18px);background:#fff;}',
    'input:disabled+.rf1-slider{opacity:.5;cursor:not-allowed;}',
    '.rf1-manage-btns{display:flex;gap:10px;}',
  ].join('');

  var BANNER_HTML = [
    '<style>', CSS, '</style>',
    '<div id="rf1-consent-overlay" role="presentation"></div>',
    '<aside id="rf1-consent-banner" role="dialog" aria-modal="true" aria-label="Privacy Settings">',
      '<div class="rf1-cb-inner">',
        '<div class="rf1-cb-row1">',
          '<div class="rf1-cb-text">',
            '<strong>🏁 Your Privacy, Your Choice</strong>',
            '<p>We use cookies to power analytics and personalised content. Essential cookies always run. ',
            '<a href="#" onclick="document.getElementById(\'rf1-manage-btn\').click();return false;" style="color:#e10600;text-decoration:none;">Change Preferences</a>',
            ' &nbsp;·&nbsp; <a href="/privacy.html" target="_blank" rel="noopener" style="color:#666;text-decoration:none;font-size:.85em;">Privacy Policy</a></p>',
          '</div>',
          '<div class="rf1-cb-btns">',
            '<button class="rf1-btn rf1-btn-accept" id="rf1-accept-all">Accept All</button>',
            '<button class="rf1-btn rf1-btn-manage" id="rf1-manage-btn">Manage</button>',
            '<button class="rf1-btn rf1-btn-deny" id="rf1-deny-all">Deny All</button>',
          '</div>',
        '</div>',
        /* Manage panel */
        '<div class="rf1-cb-manage" id="rf1-manage-panel">',
          '<div class="rf1-toggles">',
            buildToggle('necessary', 'Essential', 'Site functionality, security', true, true),
            buildToggle('analytics', 'Analytics', 'Page views & performance', false, false),
            buildToggle('marketing', 'Marketing', 'Personalised ads & retargeting', false, false),
            buildToggle('functional', 'Functional', 'Live chat & video embeds', false, false),
          '</div>',
          '<div class="rf1-manage-btns">',
            '<button class="rf1-btn rf1-btn-accept" id="rf1-save-prefs">Save My Preferences</button>',
            '<button class="rf1-btn rf1-btn-accept" id="rf1-accept-all-2" style="background:#1a7a1a;">Accept All</button>',
          '</div>',
        '</div>',
      '</div>',
    '</aside>',
  ].join('');

  function buildToggle(id, label, desc, checked, disabled) {
    var disAttr = disabled ? ' disabled' : '';
    var chkAttr = checked  ? ' checked'  : '';
    return [
      '<div class="rf1-toggle-row">',
        '<div class="rf1-toggle-label">',
          '<strong>', label, '</strong>',
          '<span>', desc, (disabled ? ' (Always on)' : ''), '</span>',
        '</div>',
        '<label class="rf1-switch" aria-label="Toggle ', label, '">',
          '<input type="checkbox" id="rf1-chk-', id, '"', chkAttr, disAttr, '>',
          '<span class="rf1-slider"></span>',
        '</label>',
      '</div>',
    ].join('');
  }

  /* ── show / hide ─────────────────────────────────────────── */
  function showBanner() {
    var div = document.createElement('div');
    div.innerHTML = BANNER_HTML;
    document.body.appendChild(div);

    document.getElementById('rf1-accept-all').onclick  = acceptAll;
    document.getElementById('rf1-accept-all-2').onclick = acceptAll;
    document.getElementById('rf1-deny-all').onclick    = denyAll;
    document.getElementById('rf1-manage-btn').onclick  = toggleManage;
    document.getElementById('rf1-save-prefs').onclick  = savePrefs;

    // Clicking the overlay doesn't close (intentional — user must choose)
  }

  function hideBanner() {
    var banner  = document.getElementById(BANNER_ID);
    var overlay = document.getElementById(OVERLAY_ID);
    if (banner)  banner.parentElement  && banner.parentElement.remove
                 ? banner.closest('div').remove()
                 : (banner.style.display = 'none');
    if (overlay) overlay.remove && overlay.remove();
    // simpler: just remove the wrapper div
    var wrap = document.querySelector('#rf1-consent-overlay');
    if (wrap && wrap.parentElement) wrap.parentElement.remove();
  }

  function toggleManage() {
    var panel = document.getElementById('rf1-manage-panel');
    if (panel) panel.classList.toggle('open');
  }

  /* ── consent actions ──────────────────────────────────────── */
  function acceptAll() {
    saveConsent({ analytics: true, marketing: true, functional: true });
    hideBanner();
  }

  function denyAll() {
    saveConsent({ analytics: false, marketing: false, functional: false });
    hideBanner();
  }

  function savePrefs() {
    var get = function(id) {
      var el = document.getElementById('rf1-chk-' + id);
      return el ? el.checked : false;
    };
    saveConsent({
      analytics:  get('analytics'),
      marketing:  get('marketing'),
      functional: get('functional'),
    });
    hideBanner();
  }

  /* ── entry point ─────────────────────────────────────────── */
  function init() {
    var existing = loadConsent();

    if (existing) {
      // Consent already given — release Tealium immediately
      releaseTealium(existing);
      // Re-fire event so late-loading scripts catch it
      try {
        window.dispatchEvent(new CustomEvent('rf1:consent', { detail: existing, bubbles: true }));
      } catch (e) {}
      return;
    }

    // No prior consent — show banner
    if (document.body) {
      showBanner();
    } else {
      document.addEventListener('DOMContentLoaded', showBanner);
    }
  }

  // Expose public API
  window.RF1Consent = {
    getConsent: loadConsent,
    acceptAll:  acceptAll,
    denyAll:    denyAll,
    reset: function () {
      var cats = ['necessary','analytics','marketing','functional','ts'];
      cats.forEach(function(c) {
        document.cookie = COOKIE_PREFIX + c + '=;expires=Thu, 01 Jan 1970 00:00:00 UTC;path=/;SameSite=Strict';
      });
      try { localStorage.removeItem(LS_KEY); } catch(e) {}
    },
    showBanner: showBanner,
  };

  init();
})();
