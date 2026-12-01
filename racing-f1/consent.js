/**
 * Racing F1 — First-Party Consent Manager
 * OneTrust-style: initial banner + persistent floating button + full preference centre
 *
 * Cookies (SameSite=Strict, host-only):
 *   rf1_consent_necessary   = "1"
 *   rf1_consent_analytics   = "1"|"0"
 *   rf1_consent_marketing   = "1"|"0"
 *   rf1_consent_functional  = "1"|"0"
 *   rf1_consent_ts          = unix-timestamp
 */
(function () {
  'use strict';

  /* ── config ──────────────────────────────────────────────── */
  var PREFIX       = 'rf1_consent_';
  var LS_KEY       = 'rf1_consent';
  var EXPIRY_DAYS  = 365;

  /* ── cookie helpers ──────────────────────────────────────── */
  function setCookie(name, value) {
    var d = new Date();
    d.setTime(d.getTime() + EXPIRY_DAYS * 86400000);
    document.cookie = PREFIX + name + '=' + value
      + '; expires=' + d.toUTCString()
      + '; path=/; SameSite=Strict';
  }
  function getCookie(name) {
    var key = PREFIX + name + '=';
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
    try { localStorage.setItem(LS_KEY, JSON.stringify(prefs)); } catch (e) {}
    try { window.dispatchEvent(new CustomEvent('rf1:consent', { detail: prefs, bubbles: true })); } catch (e) {}
    releaseTealium(prefs);
  }
  function loadConsent() {
    if (getCookie('necessary') === '1') {
      return {
        necessary:  true,
        analytics:  getCookie('analytics')  === '1',
        marketing:  getCookie('marketing')  === '1',
        functional: getCookie('functional') === '1',
        ts: parseInt(getCookie('ts') || '0', 10)
      };
    }
    try { var r = localStorage.getItem(LS_KEY); if (r) return JSON.parse(r); } catch (e) {}
    return null;
  }
  function releaseTealium(prefs) {
    var utag = window.utag;
    if (!utag || !utag.cfg || utag.cfg.noload === false) return;
    utag.cfg.noload = false;
    var base = window.utag_data || {};
    base.consent_necessary  = '1';
    base.consent_analytics  = prefs.analytics  ? '1' : '0';
    base.consent_marketing  = prefs.marketing  ? '1' : '0';
    base.consent_functional = prefs.functional ? '1' : '0';
    base.consent_source     = 'rf1-first-party';
    try { utag.view(base); } catch (e) {}
  }

  /* ── styles ──────────────────────────────────────────────── */
  var CSS = `
/* ── Reset scope ── */
#rf1-consent-wrap *{box-sizing:border-box;margin:0;padding:0;font-family:'Rajdhani',system-ui,sans-serif;}
#rf1-fab *{box-sizing:border-box;}

/* ── Overlay ── */
#rf1-overlay{
  position:fixed;inset:0;background:rgba(0,0,0,.65);
  z-index:99997;backdrop-filter:blur(3px);
  animation:rf1-fadein .2s ease;
}
@keyframes rf1-fadein{from{opacity:0}to{opacity:1}}

/* ── Bottom banner (initial) ── */
#rf1-banner{
  position:fixed;bottom:0;left:0;right:0;z-index:99999;
  background:#1a1a1a;
  border-top:3px solid #e10600;
  box-shadow:0 -6px 48px rgba(0,0,0,.8);
  animation:rf1-slideup .35s cubic-bezier(.22,.61,.36,1);
}
@keyframes rf1-slideup{from{transform:translateY(100%)}to{transform:translateY(0)}}
.rf1-banner-inner{
  max-width:1200px;margin:0 auto;
  padding:20px 28px;
  display:flex;align-items:center;gap:24px;flex-wrap:wrap;
}
.rf1-banner-left{flex:1;min-width:260px;}
.rf1-banner-left .rf1-logo-row{
  display:flex;align-items:center;gap:10px;margin-bottom:8px;
}
.rf1-cookie-icon{
  width:32px;height:32px;flex-shrink:0;
  background:#e10600;border-radius:50%;
  display:flex;align-items:center;justify-content:center;
}
.rf1-banner-title{
  font-family:'Orbitron',system-ui,sans-serif;
  font-size:.85rem;font-weight:700;
  letter-spacing:1px;color:#fff;text-transform:uppercase;
}
.rf1-banner-desc{color:#aaa;font-size:.88rem;line-height:1.5;}
.rf1-banner-desc a{color:#e10600;text-decoration:none;font-weight:600;}
.rf1-banner-desc a:hover{text-decoration:underline;}
.rf1-banner-actions{
  display:flex;gap:10px;align-items:center;flex-wrap:wrap;flex-shrink:0;
}

/* ── Buttons ── */
.rf1-btn{
  display:inline-flex;align-items:center;justify-content:center;gap:8px;
  padding:11px 22px;border-radius:6px;cursor:pointer;border:none;
  font-family:'Orbitron',system-ui,sans-serif;
  font-size:.7rem;font-weight:700;letter-spacing:.5px;text-transform:uppercase;
  transition:all .15s;white-space:nowrap;
}
.rf1-btn:hover{transform:translateY(-1px);}
.rf1-btn:active{transform:translateY(0);}
.rf1-btn-accept{background:#e10600;color:#fff;box-shadow:0 2px 16px rgba(225,6,0,.35);}
.rf1-btn-accept:hover{box-shadow:0 4px 24px rgba(225,6,0,.55);}
.rf1-btn-manage{background:transparent;color:#fff;border:1.5px solid #444;}
.rf1-btn-manage:hover{border-color:#888;background:#222;}
.rf1-btn-deny{background:transparent;color:#666;border:1px solid #2a2a2a;font-size:.65rem;padding:9px 16px;}
.rf1-btn-deny:hover{color:#aaa;border-color:#444;}
.rf1-btn-save{background:#1a6e1a;color:#fff;box-shadow:0 2px 12px rgba(26,110,26,.4);}
.rf1-btn-save:hover{box-shadow:0 4px 20px rgba(26,110,26,.6);background:#1f8a1f;}

/* ── Preference Centre (modal) ── */
#rf1-pref-modal{
  position:fixed;inset:0;z-index:99998;
  display:flex;align-items:center;justify-content:center;
  padding:20px;
}
#rf1-pref-box{
  background:#111;
  border:1px solid #2a2a2a;
  border-top:3px solid #e10600;
  border-radius:12px;
  width:100%;max-width:680px;
  max-height:90vh;overflow-y:auto;
  box-shadow:0 24px 80px rgba(0,0,0,.9);
  animation:rf1-popin .25s cubic-bezier(.22,.61,.36,1);
}
@keyframes rf1-popin{from{opacity:0;transform:scale(.95)}to{opacity:1;transform:scale(1)}}

/* scrollbar */
#rf1-pref-box::-webkit-scrollbar{width:4px;}
#rf1-pref-box::-webkit-scrollbar-track{background:#0d0d0d;}
#rf1-pref-box::-webkit-scrollbar-thumb{background:#333;border-radius:2px;}

.rf1-pref-header{
  display:flex;align-items:center;justify-content:space-between;
  padding:22px 28px 18px;
  border-bottom:1px solid #1e1e1e;
  position:sticky;top:0;background:#111;z-index:2;
}
.rf1-pref-header-left{display:flex;align-items:center;gap:12px;}
.rf1-pref-header-title{
  font-family:'Orbitron',system-ui,sans-serif;
  font-size:.95rem;font-weight:700;color:#fff;letter-spacing:.5px;
}
.rf1-pref-header-sub{font-size:.8rem;color:#666;margin-top:2px;}
.rf1-close-btn{
  width:32px;height:32px;border-radius:50%;border:1px solid #333;
  background:transparent;color:#888;cursor:pointer;
  display:flex;align-items:center;justify-content:center;
  font-size:1.2rem;line-height:1;transition:all .15s;flex-shrink:0;
}
.rf1-close-btn:hover{background:#222;color:#fff;border-color:#555;}

.rf1-pref-body{padding:0 28px 20px;}
.rf1-pref-intro{
  padding:16px 0 20px;
  color:#888;font-size:.88rem;line-height:1.6;
  border-bottom:1px solid #1a1a1a;margin-bottom:4px;
}
.rf1-pref-intro a{color:#e10600;text-decoration:none;}
.rf1-pref-intro a:hover{text-decoration:underline;}

/* Category accordion rows */
.rf1-cat{
  border-bottom:1px solid #1a1a1a;
  overflow:hidden;
}
.rf1-cat-header{
  display:flex;align-items:center;gap:12px;
  padding:16px 0;cursor:pointer;
  user-select:none;
}
.rf1-cat-header:hover .rf1-cat-name{color:#fff;}
.rf1-cat-expand{
  width:20px;height:20px;border-radius:50%;
  border:1px solid #333;background:#1a1a1a;
  display:flex;align-items:center;justify-content:center;
  flex-shrink:0;transition:transform .2s;
  color:#666;font-size:.7rem;
}
.rf1-cat.open .rf1-cat-expand{transform:rotate(180deg);}
.rf1-cat-info{flex:1;}
.rf1-cat-name{
  font-size:.9rem;font-weight:600;color:#ddd;
  display:flex;align-items:center;gap:8px;
}
.rf1-cat-name .rf1-always-on{
  font-family:'Orbitron',system-ui,sans-serif;
  font-size:.6rem;font-weight:700;letter-spacing:.5px;
  color:#2a9d2a;border:1px solid #2a9d2a;
  border-radius:3px;padding:2px 7px;text-transform:uppercase;
}
.rf1-cat-desc{font-size:.8rem;color:#555;margin-top:3px;}

/* Toggle switch */
.rf1-toggle{position:relative;width:46px;height:26px;flex-shrink:0;}
.rf1-toggle input{opacity:0;width:0;height:0;position:absolute;}
.rf1-track{
  position:absolute;inset:0;
  background:#2a2a2a;border-radius:26px;
  cursor:pointer;transition:.2s;
  border:1px solid #333;
}
.rf1-track:before{
  content:"";position:absolute;
  width:20px;height:20px;
  left:2px;top:2px;
  background:#555;border-radius:50%;transition:.2s;
}
input:checked+.rf1-track{background:#e10600;border-color:#e10600;}
input:checked+.rf1-track:before{transform:translateX(20px);background:#fff;}
input:disabled+.rf1-track{opacity:.7;cursor:not-allowed;}
input:disabled+.rf1-track:before{background:#2a9d2a;}
input:disabled:checked+.rf1-track{background:#1a6e1a;border-color:#1a6e1a;}

/* Accordion detail panel */
.rf1-cat-detail{
  display:none;padding:0 0 16px 32px;
}
.rf1-cat.open .rf1-cat-detail{display:block;}
.rf1-cat-detail p{color:#555;font-size:.82rem;line-height:1.6;}
.rf1-cat-detail ul{
  margin:10px 0 0 16px;
  color:#555;font-size:.82rem;line-height:1.8;
}
.rf1-cat-detail li::marker{color:#e10600;}

/* Footer buttons */
.rf1-pref-footer{
  display:flex;align-items:center;justify-content:space-between;gap:12px;
  padding:20px 28px;
  border-top:1px solid #1e1e1e;
  flex-wrap:wrap;
  position:sticky;bottom:0;background:#111;z-index:2;
}
.rf1-pref-footer-left{display:flex;gap:10px;flex-wrap:wrap;}
.rf1-last-updated{font-size:.75rem;color:#444;align-self:center;}

/* ── Floating FAB (always visible after consent) ── */
#rf1-fab{
  position:fixed;bottom:24px;left:24px;z-index:99996;
  display:none; /* shown after consent or immediately */
}
#rf1-fab button{
  width:52px;height:52px;border-radius:50%;
  background:#1a1a1a;border:2px solid #333;
  cursor:pointer;
  display:flex;align-items:center;justify-content:center;
  box-shadow:0 4px 20px rgba(0,0,0,.6);
  transition:all .2s;position:relative;
}
#rf1-fab button:hover{
  background:#222;border-color:#e10600;
  box-shadow:0 6px 28px rgba(225,6,0,.35);
  transform:scale(1.08);
}
#rf1-fab-tooltip{
  position:absolute;bottom:62px;left:50%;transform:translateX(-50%);
  background:#1a1a1a;border:1px solid #333;
  color:#ccc;font-size:.72rem;white-space:nowrap;
  padding:5px 10px;border-radius:5px;
  opacity:0;pointer-events:none;transition:opacity .15s;
  font-family:'Rajdhani',system-ui,sans-serif;letter-spacing:.3px;
}
#rf1-fab button:hover #rf1-fab-tooltip{opacity:1;}

@media(max-width:600px){
  .rf1-banner-inner{flex-direction:column;align-items:flex-start;}
  .rf1-banner-actions{width:100%;}
  .rf1-btn{flex:1;text-align:center;}
  .rf1-pref-box{max-height:95vh;}
  #rf1-fab{bottom:16px;left:16px;}
}
`;

  /* ── cookie SVG icon ─────────────────────────────────────── */
  var COOKIE_SVG = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><circle cx="12" cy="12" r="10" stroke="white" stroke-width="1.5" fill="none"/><circle cx="8" cy="9" r="1.5" fill="white"/><circle cx="14" cy="7" r="1" fill="white"/><circle cx="15" cy="13" r="1.5" fill="white"/><circle cx="9" cy="15" r="1" fill="white"/><circle cx="12" cy="11" r="1" fill="white"/></svg>';

  /* ── build DOM ───────────────────────────────────────────── */
  function buildUI() {
    // Inject CSS
    var style = document.createElement('style');
    style.textContent = CSS;
    document.head.appendChild(style);

    // Wrapper
    var wrap = document.createElement('div');
    wrap.id = 'rf1-consent-wrap';
    document.body.appendChild(wrap);

    // Overlay (shared by banner + modal)
    var overlay = document.createElement('div');
    overlay.id = 'rf1-overlay';
    wrap.appendChild(overlay);

    // Banner
    wrap.appendChild(makeBanner());

    // Preference modal (hidden initially)
    var modal = makePrefModal();
    modal.style.display = 'none';
    wrap.appendChild(modal);

    // FAB
    document.body.appendChild(makeFAB());

    // Wire overlay click → dismiss banner only (not modal)
    overlay.addEventListener('click', function () {
      if (document.getElementById('rf1-pref-modal').style.display !== 'none') return;
      // clicking overlay outside banner doesn't auto-dismiss (user must choose)
    });
  }

  function makeBanner() {
    var el = document.createElement('div');
    el.id = 'rf1-banner';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-label', 'Privacy Settings');
    el.innerHTML = `
      <div class="rf1-banner-inner">
        <div class="rf1-banner-left">
          <div class="rf1-logo-row">
            <div class="rf1-cookie-icon">${COOKIE_SVG}</div>
            <span class="rf1-banner-title">Privacy Preferences</span>
          </div>
          <p class="rf1-banner-desc">
            We use cookies and similar technologies to enhance your experience, analyse site usage, and serve personalised content.
            <a href="/privacy.html" target="_blank" rel="noopener">Privacy Policy</a>
          </p>
        </div>
        <div class="rf1-banner-actions">
          <button class="rf1-btn rf1-btn-accept" id="rf1-accept-all">Accept All</button>
          <button class="rf1-btn rf1-btn-manage" id="rf1-manage-btn">Manage Preferences</button>
          <button class="rf1-btn rf1-btn-deny" id="rf1-deny-all">Reject All</button>
        </div>
      </div>`;
    return el;
  }

  function makePrefModal() {
    var el = document.createElement('div');
    el.id = 'rf1-pref-modal';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-label', 'Cookie Preference Centre');
    el.innerHTML = `
      <div id="rf1-pref-box">
        <div class="rf1-pref-header">
          <div class="rf1-pref-header-left">
            <div class="rf1-cookie-icon">${COOKIE_SVG}</div>
            <div>
              <div class="rf1-pref-header-title">Cookie Preference Centre</div>
              <div class="rf1-pref-header-sub">Manage your consent by category</div>
            </div>
          </div>
          <button class="rf1-close-btn" id="rf1-pref-close" aria-label="Close">&#10005;</button>
        </div>

        <div class="rf1-pref-body">
          <p class="rf1-pref-intro">
            When you visit our site, we may store or retrieve information through cookies.
            This may be used for site functionality, analytics, or marketing.
            Your preferences are saved as first-party cookies on this domain.
            <a href="/privacy.html" target="_blank" rel="noopener">Read our full Privacy Policy ↗</a>
          </p>

          ${makeCategory('necessary', 'Strictly Necessary', 'Required for the site to function. Cannot be disabled.', true,
            'These cookies are essential to provide you with services available through our website.',
            ['Session management and security', 'Shopping cart functionality', 'User authentication', 'Load balancing'])}

          ${makeCategory('analytics', 'Performance & Analytics', 'Help us understand how visitors use the site.', false,
            'These cookies collect information about how you use our website — which pages you visit, how long you spend, and any errors.',
            ['Page view tracking (Tealium / Adobe Analytics)', 'Session duration and bounce rate', 'Error and performance monitoring', 'A/B test measurement'])}

          ${makeCategory('marketing', 'Targeting & Marketing', 'Used to deliver relevant ads and track campaign effectiveness.', false,
            'These cookies are set by our advertising partners to build a profile of your interests and show relevant ads on other sites.',
            ['Personalised advertising', 'Cross-site tracking for retargeting', 'Social media pixels', 'Campaign attribution'])}

          ${makeCategory('functional', 'Functional', 'Enhanced features like live chat and video.', false,
            'These cookies allow the website to remember choices you make and provide enhanced, more personal features.',
            ['Live chat support widgets', 'Video player preferences', 'Language and region settings', 'Saved search filters'])}
        </div>

        <div class="rf1-pref-footer">
          <div class="rf1-pref-footer-left">
            <button class="rf1-btn rf1-btn-accept" id="rf1-pref-accept-all">Accept All</button>
            <button class="rf1-btn rf1-btn-save" id="rf1-pref-save">Save My Preferences</button>
            <button class="rf1-btn rf1-btn-deny" id="rf1-pref-deny">Reject All</button>
          </div>
          <span class="rf1-last-updated">Last updated: Dec 2026</span>
        </div>
      </div>`;
    return el;
  }

  function makeCategory(id, name, desc, disabled, detail, bullets) {
    var alwaysTag = disabled ? '<span class="rf1-always-on">Always Active</span>' : '';
    var bulletHTML = bullets.map(function(b){ return '<li>' + b + '</li>'; }).join('');
    return `
      <div class="rf1-cat" id="rf1-cat-${id}">
        <div class="rf1-cat-header" onclick="window._rf1ToggleCat('${id}')">
          <span class="rf1-cat-expand">&#9660;</span>
          <div class="rf1-cat-info">
            <div class="rf1-cat-name">${name} ${alwaysTag}</div>
            <div class="rf1-cat-desc">${desc}</div>
          </div>
          <label class="rf1-toggle" onclick="event.stopPropagation()">
            <input type="checkbox" id="rf1-chk-${id}" ${disabled ? 'checked disabled' : ''}>
            <span class="rf1-track"></span>
          </label>
        </div>
        <div class="rf1-cat-detail">
          <p>${detail}</p>
          <ul>${bulletHTML}</ul>
        </div>
      </div>`;
  }

  function makeFAB() {
    var el = document.createElement('div');
    el.id = 'rf1-fab';
    el.innerHTML = `
      <button onclick="window.RF1Consent.openPreferences()" aria-label="Cookie Preferences">
        ${COOKIE_SVG.replace('width="18" height="18"', 'width="22" height="22"')}
        <span id="rf1-fab-tooltip">Cookie Preferences</span>
      </button>`;
    return el;
  }

  /* ── accordion ───────────────────────────────────────────── */
  window._rf1ToggleCat = function(id) {
    var cat = document.getElementById('rf1-cat-' + id);
    if (cat) cat.classList.toggle('open');
  };

  /* ── actions ─────────────────────────────────────────────── */
  function acceptAll() {
    saveConsent({ analytics: true, marketing: true, functional: true });
    closeBanner(); closeModal();
    showFAB();
  }
  function denyAll() {
    saveConsent({ analytics: false, marketing: false, functional: false });
    closeBanner(); closeModal();
    showFAB();
  }
  function savePrefs() {
    var get = function(id) {
      var el = document.getElementById('rf1-chk-' + id);
      return el && !el.disabled ? el.checked : (id === 'necessary');
    };
    saveConsent({ analytics: get('analytics'), marketing: get('marketing'), functional: get('functional') });
    closeBanner(); closeModal();
    showFAB();
  }

  function closeBanner() {
    var b = document.getElementById('rf1-banner');
    if (b) { b.style.animation = 'rf1-slideup .25s reverse forwards'; setTimeout(function(){ b.remove(); }, 250); }
    var pref = document.getElementById('rf1-pref-modal');
    if (!pref || pref.style.display === 'none') removeOverlay();
  }
  function closeModal() {
    var m = document.getElementById('rf1-pref-modal');
    if (m) m.style.display = 'none';
    var banner = document.getElementById('rf1-banner');
    if (!banner) removeOverlay();
  }
  function removeOverlay() {
    var o = document.getElementById('rf1-overlay');
    if (o) o.remove();
  }
  function showFAB() {
    var fab = document.getElementById('rf1-fab');
    if (fab) fab.style.display = 'block';
  }

  /* ── open preference centre (called from FAB + footer link) ─ */
  function openPreferences() {
    // If banner gone, inject overlay
    if (!document.getElementById('rf1-overlay')) {
      var o = document.createElement('div');
      o.id = 'rf1-overlay';
      var wrap = document.getElementById('rf1-consent-wrap');
      if (wrap) wrap.insertBefore(o, wrap.firstChild);
      else document.body.appendChild(o);
    }
    var modal = document.getElementById('rf1-pref-modal');
    if (!modal) {
      // preference centre not in DOM yet — rebuild it
      var wrap2 = document.getElementById('rf1-consent-wrap');
      if (!wrap2) { wrap2 = document.createElement('div'); wrap2.id = 'rf1-consent-wrap'; document.body.appendChild(wrap2); }
      var m2 = makePrefModal();
      wrap2.appendChild(m2);
      modal = m2;
      wireModal();
    }
    // Populate toggles with current consent
    var prefs = loadConsent();
    ['analytics','marketing','functional'].forEach(function(cat) {
      var el = document.getElementById('rf1-chk-' + cat);
      if (el) el.checked = prefs ? prefs[cat] : false;
    });
    modal.style.display = 'flex';
    modal.focus && modal.focus();
  }

  function wireModal() {
    var close  = document.getElementById('rf1-pref-close');
    var accept = document.getElementById('rf1-pref-accept-all');
    var save   = document.getElementById('rf1-pref-save');
    var deny   = document.getElementById('rf1-pref-deny');
    if (close)  close.onclick  = closeModal;
    if (accept) accept.onclick = acceptAll;
    if (save)   save.onclick   = savePrefs;
    if (deny)   deny.onclick   = denyAll;
  }

  /* ── wire footer "Cookie Settings" links ─────────────────── */
  function wireFooterLinks() {
    document.querySelectorAll('[data-track*="cookie"],[href*="cookie"],[id*="cookie"],[class*="cookie-settings"]')
      .forEach(function(el) {
        if (el.tagName === 'A' || el.tagName === 'BUTTON') {
          el.addEventListener('click', function(e) {
            e.preventDefault();
            window.RF1Consent.openPreferences();
          });
        }
      });
  }

  /* ── public API ──────────────────────────────────────────── */
  window.RF1Consent = {
    getConsent:      loadConsent,
    acceptAll:       acceptAll,
    denyAll:         denyAll,
    openPreferences: openPreferences,
    reset: function () {
      ['necessary','analytics','marketing','functional','ts'].forEach(function(c) {
        document.cookie = PREFIX + c + '=;expires=Thu,01 Jan 1970 00:00:00 UTC;path=/;SameSite=Strict';
      });
      try { localStorage.removeItem(LS_KEY); } catch(e) {}
    },
  };

  /* ── init ────────────────────────────────────────────────── */
  function init() {
    var existing = loadConsent();
    if (document.body) {
      buildUI();
      wireModal();
      document.getElementById('rf1-accept-all').onclick = acceptAll;
      document.getElementById('rf1-manage-btn').onclick = function() { openPreferences(); };
      document.getElementById('rf1-deny-all').onclick   = denyAll;
      if (existing) {
        // already consented — hide banner, show FAB only
        var banner = document.getElementById('rf1-banner');
        if (banner) banner.remove();
        removeOverlay();
        showFAB();
        releaseTealium(existing);
        try { window.dispatchEvent(new CustomEvent('rf1:consent', { detail: existing, bubbles: true })); } catch(e) {}
      }
      wireFooterLinks();
    } else {
      document.addEventListener('DOMContentLoaded', init);
    }
  }

  init();
})();
