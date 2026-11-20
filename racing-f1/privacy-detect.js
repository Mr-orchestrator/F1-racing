/**
 * privacy-detect.js  — v3
 *
 * ONE Tealium EventStream call per browser session.
 *
 * Session strategy
 * ───────────────────────────────────────────────────────────────────────────
 * On first page load:
 *   • Run all fingerprint probes.
 *   • If a privacy browser is detected, fire ONE event (utag.link or sendBeacon).
 *   • Write a session cookie  __pb_s=1  (no expiry = cleared when tab/browser closes).
 *   • Write sessionStorage   __pb_v=<json>  (same lifetime, survives page navigations).
 *
 * On subsequent page loads in the same session:
 *   • Cookie present  → skip all probes, skip beacon, just attach interaction listeners.
 *   • Cookie absent but sessionStorage present → Forget Me wiped the cookie — that IS
 *     a signal; fire once more with forget_me_confirmed:true.
 *   • Both absent → new session, run full probes again.
 *
 * window.__pb  (single global variable)
 * ───────────────────────────────────────────────────────────────────────────
 *   window.__pb = {
 *     detected:      boolean,
 *     browser_name:  string,
 *     shield_level:  string,
 *     signals:       string[],   // blocked_vendors list
 *     forget_me:     boolean,
 *     payload:       object,     // full Tealium payload (also merged into utag_data)
 *   }
 *
 * utag_data integration
 * ───────────────────────────────────────────────────────────────────────────
 *   • Merges __pb.payload into window.utag_data before firing.
 *   • If window.utag is ready → utag.link(payload).
 *   • If utag not yet ready   → waits up to 4 s for utag.link to appear.
 *   • If utag never loads     → falls back to sendBeacon(/api/collect).
 */
(async () => {

  // ── Constants ─────────────────────────────────────────────────────────────
  const COLLECT_URL  = '/api/collect';
  const COOKIE_NAME  = '__pb_s';
  const STORE_KEY    = '__pb_v';
  const TEALIUM_ACCT = 'cognizant-sandbox';
  const TEALIUM_PROF = 'cookieless-demo';
  const TEALIUM_EVT  = 'privacy_browser_visit';

  // ── Helpers ───────────────────────────────────────────────────────────────
  const readCookie = (name) => {
    const m = document.cookie.match(new RegExp('(?:^|;)\\s*' + name + '=([^;]*)'));
    return m ? m[1] : null;
  };

  const setSessionCookie = () => {
    // No expires → session cookie (cleared on tab/browser close, wiped by Forget Me)
    document.cookie = `${COOKIE_NAME}=1; path=/; SameSite=Strict`;
  };

  const readStore = () => {
    try { return JSON.parse(sessionStorage.getItem(STORE_KEY) || 'null'); } catch { return null; }
  };

  const writeStore = (obj) => {
    try { sessionStorage.setItem(STORE_KEY, JSON.stringify(obj)); } catch {}
  };

  // ── Check session state ───────────────────────────────────────────────────
  const cookiePresent = readCookie(COOKIE_NAME) === '1';
  const storedData    = readStore();

  // Already fired this session — just attach interaction listeners and exit probes.
  if (cookiePresent && storedData) {
    window.__pb = storedData;
    attachInteractions();
    return;
  }

  // Cookie gone but storage present → Forget Me wiped cookie mid-session.
  // Fire once more with the flag set.
  const forgetMeConfirmed = !cookiePresent && storedData !== null;

  // ── Detect Forget Me from storage probe ──────────────────────────────────
  // localStorage write fails silently in Brave Forget Me mode.
  let forgetMeProbe = false;
  try {
    const k = '__pb_p__';
    localStorage.setItem(k, '1');
    forgetMeProbe = localStorage.getItem(k) !== '1';
    localStorage.removeItem(k);
  } catch { forgetMeProbe = true; }

  const forgetMe = forgetMeProbe || forgetMeConfirmed;

  // ── Build result object (populated by probes below) ──────────────────────
  const result = {
    detected:       false,
    browser_name:   'unknown',
    shield_level:   null,
    signals:        [],         // blocked_vendors
    forget_me:      forgetMe,
    payload:        null,       // set after probes complete
  };

  // ── Run all fingerprint probes ────────────────────────────────────────────
  const signals    = result.signals;
  const fp         = {
    webgl_vendor:             null,
    webgl_renderer:           null,
    webgl_ext_count:          null,
    webgpu_vendor:            '',
    audio_fp_sum:             null,
    battery_level:            null,
    perf_timer_precision_ms:  null,
    font_substitution_count:  0,
    device_count:             null,
    canvas_fp_length:         null,
    screen_width:             screen.width,
    screen_height:            screen.height,
  };

  let browserName = 'unknown';

  // 1. Brave API ───────────────────────────────────────────────────────────
  if (navigator.brave) {
    try {
      if (await navigator.brave.isBrave()) {
        browserName = 'Brave';
        signals.push('brave-api');
      }
    } catch {}
  }

  // 2. DuckDuckGo ──────────────────────────────────────────────────────────
  if (/DuckDuckGo/i.test(navigator.userAgent)) {
    browserName = 'DuckDuckGo';
    signals.push('ddg-shields');
  }

  // 3. Canvas farbling ─────────────────────────────────────────────────────
  // Brave farbles per canvas element — two elements with same draw give
  // different toDataURL output. Blank = Tor/LibreWolf (canvas removed).
  try {
    const drawCanvas = (seed) => {
      const c = document.createElement('canvas');
      c.width = 240; c.height = 60;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#f60'; ctx.fillRect(0, 0, 240, 60);
      ctx.fillStyle = '#069'; ctx.font = '14px sans-serif';
      ctx.fillText(`fp-probe-${seed}`, 4, 36);
      ctx.strokeStyle = 'rgba(102,204,0,0.8)';
      ctx.beginPath(); ctx.arc(50, 30, 20, 0, Math.PI * 2); ctx.stroke();
      return c.toDataURL('image/png');
    };
    const r1 = drawCanvas('A'), r2 = drawCanvas('B');
    fp.canvas_fp_length = r1.length;
    if (!r1 || r1.length < 200) {
      signals.push('canvas-removed');
      if (browserName === 'unknown') browserName = 'LibreWolf/Tor';
    } else if (r1 !== r2) {
      signals.push('canvas-farbled');       // per-element noise = Brave
      if (browserName === 'unknown') browserName = 'Brave';
    }
  } catch { signals.push('canvas-api-blocked'); }

  // 4. WebGL — vendor/renderer genericized + extension list (Brave v1.93+) ─
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
    if (gl) {
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      if (!ext) {
        signals.push('webgl-debug-ext-missing');
      } else {
        const vendor   = gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) || '';
        const renderer = gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || '';
        fp.webgl_vendor = vendor; fp.webgl_renderer = renderer;
        // Brave v1.93+ returns "Google Inc. (Intel)" etc. — generic pattern
        if (/^Google Inc\. \(\w+\)$/.test(vendor) || renderer.length < 15) {
          signals.push('webgl-vendor-genericized');
        }
      }
      const exts = gl.getSupportedExtensions() || [];
      fp.webgl_ext_count = exts.length;
      if (exts.length < 10) signals.push('webgl-extensions-filtered');
    }
  } catch { signals.push('webgl-blocked'); }

  // 5. WebGPU — adapter descriptors emptied (Brave v1.93+) ─────────────────
  if (navigator.gpu) {
    try {
      const adapter = await navigator.gpu.requestAdapter();
      if (adapter) {
        const info = await adapter.requestAdapterInfo();
        fp.webgpu_vendor = info.vendor || '';
        if (!info.vendor && !info.architecture && !info.device) {
          signals.push('webgpu-adapter-emptied');
        }
      }
    } catch {}
  }

  // 6. Audio farbling — two separate OfflineAudioContext renders ────────────
  // Brave farbles AudioBuffer.getChannelData per context instance.
  await (async () => {
    const render = async () => {
      const ctx = new OfflineAudioContext(1, 4096, 44100);
      const osc = ctx.createOscillator();
      osc.type = 'triangle'; osc.frequency.value = 10000;
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -50; comp.knee.value = 40;
      comp.ratio.value = 12; comp.attack.value = 0; comp.release.value = 0.25;
      osc.connect(comp); comp.connect(ctx.destination); osc.start(0);
      const buf = await ctx.startRendering();
      const data = buf.getChannelData(0);
      let sum = 0; for (let i = 0; i < 100; i++) sum += Math.abs(data[i]);
      return sum;
    };
    try {
      const [s1, s2] = await Promise.all([render(), render()]);
      fp.audio_fp_sum = s1.toFixed(10);
      if (s1 === 0 && s2 === 0)                     signals.push('audio-output-zeroed');
      else if (s1.toFixed(6) !== s2.toFixed(6))     signals.push('audio-farbled');
    } catch { signals.push('audio-api-blocked'); }
  })();

  // 7. Font restriction (Brave Standard restricts to web-safe set) ──────────
  try {
    const probe = 'mmmmmmmmmmlli';
    const c = document.createElement('canvas');
    const ctx = c.getContext('2d');
    ctx.font = '16px sans-serif';
    const baseW = ctx.measureText(probe).width;
    const testFonts = ['Arial Narrow', 'Calibri', 'Cambria', 'Trebuchet MS', 'Palatino Linotype'];
    let substituted = 0;
    for (const f of testFonts) {
      ctx.font = `16px "${f}", sans-serif`;
      if (Math.abs(ctx.measureText(probe).width - baseW) < 0.5) substituted++;
    }
    fp.font_substitution_count = substituted;
    if (substituted >= 3) signals.push('fonts-restricted');
  } catch {}

  // 8. enumerateDevices farbled ─────────────────────────────────────────────
  if (navigator.mediaDevices && navigator.mediaDevices.enumerateDevices) {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      fp.device_count = devices.length;
      if (devices.length > 0 && devices.every(d => !d.label)) {
        signals.push('enumerate-devices-farbled');
      }
    } catch {}
  }

  // 9. Battery API blocked ───────────────────────────────────────────────────
  if (!navigator.getBattery) {
    signals.push('battery-api-blocked');
  } else {
    try {
      const b = await navigator.getBattery();
      fp.battery_level = b.level;
    } catch { signals.push('battery-api-blocked'); }
  }

  // 10. WebRTC local IP masked (mDNS or 0.0.0.0) ───────────────────────────
  await (async () => {
    try {
      const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
      pc.createDataChannel('');
      await pc.setLocalDescription(await pc.createOffer());
      await new Promise((resolve) => {
        const t = setTimeout(() => { pc.close(); resolve(); }, 1500);
        pc.onicecandidate = (e) => {
          if (!e.candidate) return;
          const sdp = e.candidate.candidate;
          if (/typ host/.test(sdp)) {
            if (/0\.0\.0\.0/.test(sdp) || /\.local /.test(sdp)) {
              signals.push('webrtc-ip-masked');
            }
            clearTimeout(t); pc.close(); resolve();
          }
        };
      });
    } catch { signals.push('webrtc-blocked'); }
  })();

  // 11. Performance timer precision ─────────────────────────────────────────
  // Brave: ~100μs; Firefox ETP Strict: ~1ms; Chrome: <50μs
  (() => {
    const s = []; for (let i = 0; i < 100; i++) s.push(performance.now());
    let min = Infinity;
    for (let i = 1; i < s.length; i++) { const d = s[i] - s[i-1]; if (d > 0 && d < min) min = d; }
    if (min < Infinity) {
      fp.perf_timer_precision_ms = min.toFixed(6);
      if (min >= 0.09) signals.push(min >= 1 ? 'perf-timer-1ms' : 'perf-timer-100us');
    }
  })();

  // 12. Screen farbling ─────────────────────────────────────────────────────
  if (screen.width > 800 && (screen.width % 8 !== 0 || screen.height % 8 !== 0)) {
    signals.push('screen-farbled');
  }

  // 13. Plugins farbled/hidden ───────────────────────────────────────────────
  const plugins = Array.from(navigator.plugins || []);
  if (plugins.length === 0) {
    signals.push('plugins-hidden');
  } else if (plugins.some(p => !p.name || p.name.length < 3)) {
    signals.push('plugins-farbled');
  }

  // 14. navigator.keyboard blocked ──────────────────────────────────────────
  if (navigator.keyboard) {
    try { await navigator.keyboard.getLayoutMap(); }
    catch { signals.push('keyboard-layout-blocked'); }
  }

  // 15. Safari ITP ──────────────────────────────────────────────────────────
  if (/Safari/i.test(navigator.userAgent) && !/Chrome/i.test(navigator.userAgent)) {
    browserName = 'Safari';
    if (document.hasStorageAccess) {
      try {
        if (!await document.hasStorageAccess()) signals.push('safari-itp');
      } catch {}
    }
  }

  // 16. Generic tracker-block probe ─────────────────────────────────────────
  if (signals.length === 0) {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 300);
      await fetch(
        'https://www.google-analytics.com/collect?v=1&t=pageview&tid=UA-probe&cid=0',
        { method: 'GET', mode: 'no-cors', signal: ctrl.signal, cache: 'no-store' }
      );
      clearTimeout(t);
    } catch {
      signals.push('google-analytics-blocked');
      if (browserName === 'unknown') browserName = 'privacy-browser';
    }
  }

  // 17. Forget Me escalation ─────────────────────────────────────────────────
  if (forgetMe && signals.length === 0) {
    signals.push('ephemeral-storage');
    if (browserName === 'unknown') browserName = 'Brave-ForgetMe';
  }

  // ── Decide if detected ────────────────────────────────────────────────────
  const detected = signals.length > 0;
  if (!detected) {
    window.__pb = { detected: false, signals: [], browser_name: 'unknown' };
    return;
  }

  // ── Shield level ──────────────────────────────────────────────────────────
  const hasCanvasOrAudio = signals.some(v => v.startsWith('canvas') || v.startsWith('audio'));
  const hasWebGL         = signals.some(v => v.startsWith('webgl'));
  let shieldLevel = 'partial';
  if (hasCanvasOrAudio && hasWebGL && forgetMe) shieldLevel = 'standard+forget-me';
  else if (hasCanvasOrAudio && hasWebGL)        shieldLevel = 'standard';
  else if (signals.includes('brave-api'))       shieldLevel = 'standard';

  // ── Build Tealium payload ─────────────────────────────────────────────────
  const payload = {
    tealium_account:          TEALIUM_ACCT,
    tealium_profile:          TEALIUM_PROF,
    tealium_event:            TEALIUM_EVT,
    detection_method:         'client-side-js',
    browser_name:             browserName,
    shield_level:             shieldLevel,
    shields_active:           true,
    blocked_vendors:          signals,
    forget_me_active:         forgetMe,
    forget_me_confirmed:      forgetMeConfirmed,
    page_url:                 location.href,
    page_path:                location.pathname,
    page_title:               document.title,
    referrer:                 document.referrer,
    timestamp_iso:            new Date().toISOString(),
    user_agent:               navigator.userAgent,
    hw_concurrency:           navigator.hardwareConcurrency || null,
    device_memory:            navigator.deviceMemory || null,
    fingerprint_signals_count: signals.length,
    // fingerprint surface values
    ...fp,
  };

  // ── Populate window.__pb (single global variable) ────────────────────────
  result.detected     = true;
  result.browser_name = browserName;
  result.shield_level = shieldLevel;
  result.signals      = signals;
  result.forget_me    = forgetMe;
  result.payload      = payload;
  window.__pb         = result;

  // ── Merge into utag_data if present ──────────────────────────────────────
  // utag_data is the page-level data layer. Enriching it means any subsequent
  // utag.link / utag.view call will carry privacy browser context automatically.
  if (window.utag_data) {
    Object.assign(window.utag_data, {
      pb_detected:      'true',
      pb_browser:       browserName,
      pb_shield_level:  shieldLevel,
      pb_forget_me:     String(forgetMe),
      pb_signals:       signals.join(','),
    });
  }

  // ── Fire ONE event via utag.link or sendBeacon ───────────────────────────
  const fireEvent = () => {
    if (window.utag && typeof window.utag.link === 'function') {
      window.utag.link(payload);
    } else {
      // utag not loaded — send directly via same-origin /api/collect
      const blob = new Blob([JSON.stringify(payload)], { type: 'application/json' });
      navigator.sendBeacon ? navigator.sendBeacon(COLLECT_URL, blob) : (() => {
        const xhr = new XMLHttpRequest();
        xhr.open('POST', COLLECT_URL, false);
        xhr.setRequestHeader('Content-Type', 'application/json');
        xhr.send(JSON.stringify(payload));
      })();
    }
  };

  if (window.utag) {
    fireEvent();
  } else {
    // Wait up to 4 s for utag to load, then fall back to sendBeacon
    let waited = 0;
    const poll = setInterval(() => {
      waited += 200;
      if (window.utag || waited >= 4000) {
        clearInterval(poll);
        fireEvent();
      }
    }, 200);
  }

  // ── Set session flag — prevents re-firing on page navigations ────────────
  setSessionCookie();
  writeStore(result);

  // ── Interaction tracking ──────────────────────────────────────────────────
  attachInteractions();

  function attachInteractions() {
    const data = window.__pb;
    if (!data || !data.detected) return;

    document.addEventListener('click', function (e) {
      const el = e.target.closest('button, a, [data-track], [role="button"]');
      if (!el) return;

      const iPayload = {
        ...(data.payload || {}),
        tealium_event:    'privacy_browser_interaction',
        interaction_type: 'click',
        element_tag:      el.tagName.toLowerCase(),
        element_text:     (el.innerText || el.getAttribute('aria-label') || '').trim().slice(0, 80),
        element_href:     el.href || '',
        element_id:       el.id || '',
        timestamp_iso:    new Date().toISOString(),
      };

      if (window.utag && typeof window.utag.link === 'function') {
        window.utag.link(iPayload);
      } else {
        const blob = new Blob([JSON.stringify(iPayload)], { type: 'application/json' });
        navigator.sendBeacon && navigator.sendBeacon(COLLECT_URL, blob);
      }
    }, { passive: true });
  }

})();
