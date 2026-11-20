/**
 * privacy-detect.js
 * Detects privacy browsers (Brave, Firefox strict, Safari ITP, DuckDuckGo, LibreWolf/Tor)
 * and tracks visits + interactions via first-party /api/collect proxy → Tealium EventStream.
 *
 * Strategy: same-origin sendBeacon so Brave Shields / uBlock cannot block the request.
 * No consent required — no PII collected, no cookies set.
 *
 * Brave Shield features detected:
 *   - Script blocking       → server-side Sec-GPC in _middleware.js (this script won't load)
 *   - Forget Me / ephemeral → no localStorage + no cookie, signals captured here + server-side
 *   - Fingerprinting (std)  → canvas noise (data differs across two draws)
 *   - Fingerprinting (agg)  → WebGL WEBGL_debug_renderer_info blocked + canvas blank/noisy
 *   - Tracker blocking      → GA probe fetch aborted
 *   - navigator jitter      → hardwareConcurrency / deviceMemory randomized
 */
(async () => {
  const COLLECT_URL = '/api/collect';

  // ── Detect Forget Me / ephemeral session ─────────────────────────────────
  // Brave "Forget me when I close" wipes all storage on tab close.
  // We detect it by probing whether localStorage survives a micro-write.
  let forgetMe = false;
  try {
    const key = '__pb_probe__';
    localStorage.setItem(key, '1');
    forgetMe = localStorage.getItem(key) !== '1'; // true if write was silently blocked
    localStorage.removeItem(key);
  } catch (_) {
    forgetMe = true; // storage access denied = ephemeral / private mode
  }

  const base = {
    tealium_account:    'cognizant-sandbox',
    tealium_profile:    'cookieless-demo',
    tealium_event:      'privacy_browser_visit',
    page_url:           location.href,
    page_path:          location.pathname,
    page_title:         document.title,
    referrer:           document.referrer,
    timestamp_iso:      new Date().toISOString(),
    browser_name:       'unknown',
    browser_engine:     navigator.userAgentData?.platform || '',
    shields_active:     false,
    blocked_vendors:    [],
    user_agent:         navigator.userAgent,
    forget_me_active:   forgetMe,
    // hardware jitter signals — Brave randomizes these in aggressive mode
    hw_concurrency:     navigator.hardwareConcurrency || null,
    device_memory:      navigator.deviceMemory || null,
  };

  // ── 1. Brave API ──────────────────────────────────────────────────────────
  if (navigator.brave) {
    try {
      const isBrave = await navigator.brave.isBrave();
      if (isBrave) {
        base.browser_name   = 'Brave';
        base.shields_active = true;
        base.blocked_vendors.push('brave-shields');
      }
    } catch (_) {}
  }

  // ── 2. DuckDuckGo Browser ─────────────────────────────────────────────────
  if (/DuckDuckGo/i.test(navigator.userAgent)) {
    base.browser_name   = 'DuckDuckGo';
    base.shields_active = true;
    base.blocked_vendors.push('ddg-tracking-protection');
  }

  // ── 3. Canvas fingerprinting ──────────────────────────────────────────────
  // Tor/LibreWolf: returns a blank canvas (length < 200).
  // Brave standard fingerprinting: adds imperceptible noise — same draw gives
  //   different base64 each session. We detect noise by drawing TWICE and comparing.
  // Brave aggressive fingerprinting: may also return blank.
  try {
    const draw = () => {
      const c = document.createElement('canvas');
      c.width = 200; c.height = 50;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#f60';
      ctx.fillRect(0, 0, 200, 50);
      ctx.fillStyle = '#069';
      ctx.font = '14px Arial';
      ctx.fillText('Brave shield probe 🔒', 4, 30);
      ctx.strokeStyle = 'rgba(102,204,0,0.7)';
      ctx.arc(50, 25, 20, 0, Math.PI * 2, true);
      ctx.stroke();
      return c.toDataURL('image/png');
    };
    const d1 = draw();
    const d2 = draw();

    if (!d1 || d1.length < 200) {
      // Blank — Tor, LibreWolf, or Brave aggressive FP
      base.shields_active = true;
      base.blocked_vendors.push('canvas-fingerprint-blank');
      if (base.browser_name === 'unknown') base.browser_name = 'LibreWolf/Tor';
    } else if (d1 !== d2) {
      // Noise added — Brave standard fingerprinting protection
      base.shields_active = true;
      base.blocked_vendors.push('canvas-fingerprint-noise');
      if (base.browser_name === 'unknown') base.browser_name = 'Brave';
    }
  } catch (_) {
    base.shields_active = true;
    base.blocked_vendors.push('canvas-api-blocked');
  }

  // ── 4. WebGL fingerprinting ───────────────────────────────────────────────
  // Brave blocks WEBGL_debug_renderer_info in both standard and aggressive modes.
  // This is one of the most reliable Brave signals when navigator.brave is absent.
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
    if (gl) {
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      if (!ext) {
        // Extension blocked — Brave or Firefox strict
        base.shields_active = true;
        base.blocked_vendors.push('webgl-renderer-blocked');
      } else {
        const renderer = gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || '';
        // Brave in aggressive mode returns a spoofed/generic renderer
        if (!renderer || renderer === 'Google SwiftShader' || /angle/i.test(renderer) === false && renderer.length < 10) {
          base.shields_active = true;
          base.blocked_vendors.push('webgl-renderer-spoofed');
        }
      }
    }
  } catch (_) {
    base.shields_active = true;
    base.blocked_vendors.push('webgl-blocked');
  }

  // ── 5. navigator jitter (Brave aggressive fingerprinting) ────────────────
  // Brave randomizes hardwareConcurrency and deviceMemory each session.
  // We can't detect randomization in one session, but we can flag non-standard values.
  // Standard CPUs: 2, 4, 8, 12, 16, 24, 32. Brave may return 2 or 8 always.
  // Standard deviceMemory: 0.25, 0.5, 1, 2, 4, 8. Brave caps at 8.
  // This is a soft signal — combine with others.
  const stdConcurrency = [1, 2, 4, 6, 8, 10, 12, 16, 20, 24, 28, 32, 36, 40, 48, 56, 64, 96, 128];
  const hc = navigator.hardwareConcurrency;
  if (hc && !stdConcurrency.includes(hc)) {
    base.shields_active = true;
    base.blocked_vendors.push('hw-concurrency-jitter');
  }

  // ── 6. Safari ITP ─────────────────────────────────────────────────────────
  if (/Safari/i.test(navigator.userAgent) && !/Chrome/i.test(navigator.userAgent)) {
    base.browser_name = 'Safari';
    if (document.hasStorageAccess) {
      try {
        const hasAccess = await document.hasStorageAccess();
        if (!hasAccess) {
          base.shields_active = true;
          base.blocked_vendors.push('safari-itp');
        }
      } catch (_) {}
    }
  }

  // ── 7. Generic tracker-block probe ───────────────────────────────────────
  // Fetch a known tracker URL. Brave Shields, uBlock, etc. abort the request.
  // Skipped if shields already confirmed — avoids double-counting.
  if (!base.shields_active) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 300);
      await fetch(
        'https://www.google-analytics.com/collect?v=1&t=pageview&tid=UA-probe&cid=0',
        { method: 'GET', mode: 'no-cors', signal: ctrl.signal, cache: 'no-store' }
      );
      clearTimeout(timer);
    } catch (_) {
      base.shields_active = true;
      base.blocked_vendors.push('google-analytics');
      if (base.browser_name === 'unknown') base.browser_name = 'privacy-browser';
    }
  }

  // ── 8. Forget Me / ephemeral — escalate to shields_active ────────────────
  // Even if no other probe fired, an ephemeral session is a privacy signal.
  if (forgetMe && !base.shields_active) {
    base.shields_active = true;
    base.blocked_vendors.push('ephemeral-storage');
    if (base.browser_name === 'unknown') base.browser_name = 'Brave-ForgetMe';
  }

  // ── Classify Brave shield level ──────────────────────────────────────────
  if (base.browser_name === 'Brave' || base.blocked_vendors.some(v => v.startsWith('canvas') || v.startsWith('webgl'))) {
    const hasCanvas  = base.blocked_vendors.some(v => v.startsWith('canvas'));
    const hasWebGL   = base.blocked_vendors.some(v => v.startsWith('webgl'));
    const hasForget  = forgetMe;
    if (hasCanvas && hasWebGL && hasForget) {
      base.brave_shield_level = 'aggressive+forget-me';
    } else if (hasCanvas && hasWebGL) {
      base.brave_shield_level = 'aggressive';
    } else if (hasCanvas || hasWebGL) {
      base.brave_shield_level = 'standard';
    }
  }

  // ── Only proceed if privacy browser confirmed ─────────────────────────────
  if (!base.shields_active && base.blocked_vendors.length === 0) return;

  // ── Fire page-visit beacon ────────────────────────────────────────────────
  // Uses sendBeacon (same-origin /api/collect) — survives page unload,
  // and Brave Shields cannot block same-origin requests even with scripts on.
  function beacon(payload) {
    const blob = new Blob([JSON.stringify(payload)], { type: 'application/json' });
    if (navigator.sendBeacon) {
      navigator.sendBeacon(COLLECT_URL, blob);
    } else {
      // Fallback for very old browsers
      const xhr = new XMLHttpRequest();
      xhr.open('POST', COLLECT_URL, false);
      xhr.setRequestHeader('Content-Type', 'application/json');
      xhr.send(JSON.stringify(payload));
    }
  }

  beacon(base);

  // ── Interaction tracking ──────────────────────────────────────────────────
  document.addEventListener('click', function (e) {
    const el = e.target.closest('button, a, [data-track], [role="button"]');
    if (!el) return;
    beacon({
      ...base,
      tealium_event:     'privacy_browser_interaction',
      interaction_type:  'click',
      element_tag:       el.tagName.toLowerCase(),
      element_text:      (el.innerText || el.getAttribute('aria-label') || '').trim().slice(0, 80),
      element_href:      el.href || '',
      element_id:        el.id || '',
      timestamp_iso:     new Date().toISOString(),
    });
  }, { passive: true });
})();
