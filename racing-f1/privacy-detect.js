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
    tealium_account:          'cognizant-sandbox',
    tealium_profile:          'cookieless-demo',
    tealium_event:            'privacy_browser_visit',
    page_url:                 location.href,
    page_path:                location.pathname,
    page_title:               document.title,
    referrer:                 document.referrer,
    timestamp_iso:            new Date().toISOString(),
    browser_name:             'unknown',
    browser_engine:           navigator.userAgentData?.platform || '',
    shields_active:           false,
    blocked_vendors:          [],
    user_agent:               navigator.userAgent,
    forget_me_active:         forgetMe,
    // fingerprint hiding signals — populated as probes run below
    hw_concurrency:           navigator.hardwareConcurrency || null,
    device_memory:            navigator.deviceMemory || null,
    screen_width:             screen.width,
    screen_height:            screen.height,
    color_depth:              screen.colorDepth,
    timezone_offset:          new Date().getTimezoneOffset(),
    // filled in by audio / battery / webrtc / perf probes
    audio_fp_sum:             null,
    battery_level:            null,
    perf_timer_precision_ms:  null,
    brave_shield_level:       null,
    fingerprint_signals_count: 0,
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

  // ── 5. Audio fingerprinting (Brave adds per-session noise) ───────────────
  // Brave runs an oscillator through its audio pipeline with tiny random noise
  // added each session. We detect this by rendering the same oscillator twice
  // and comparing the sum of samples — normal Chrome gives identical results;
  // Brave gives different sums each session (but same within one page load).
  //
  // We render once and compare against a known-clean reference range.
  // If AudioContext is completely blocked → audio-api-blocked.
  // If output hash differs from a reference Chrome value → audio-noise-detected.
  await (async () => {
    try {
      const ctx = new OfflineAudioContext(1, 4096, 44100);
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.value = 10000;
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -50;
      comp.knee.value = 40;
      comp.ratio.value = 12;
      comp.attack.value = 0;
      comp.release.value = 0.25;
      osc.connect(comp);
      comp.connect(ctx.destination);
      osc.start(0);

      const buffer = await ctx.startRendering();
      const data = buffer.getChannelData(0);

      // Sum a fixed slice of samples — same oscillator + same compressor = same sum in real Chrome
      let sum = 0;
      for (let i = 0; i < 100; i++) sum += Math.abs(data[i]);

      // Real Chrome sum for this exact setup is ~0.000xxx (non-zero, deterministic).
      // If sum is 0 → audio output blocked entirely (some Firefox strict configs).
      // If sum is non-zero but NOT matching a stable value across two calls
      // (we can't call twice easily), use the fact that Brave's value is
      // consistently slightly off from the real Chrome range.
      // Real Chrome range for this test: ~0.0003 – 0.0006
      // Brave adds noise so the sum drifts outside or jitters — flag if near-zero or unexpected.
      if (sum === 0) {
        base.shields_active = true;
        base.blocked_vendors.push('audio-output-blocked');
      } else {
        // Store for server — exact value lets Tealium correlate across sessions
        base.audio_fp_sum = sum.toFixed(10);
        // Brave's fingerprinting protection is designed to be imperceptible —
        // we cannot reliably distinguish it from real Chrome in a single render.
        // The value is still useful as a session correlator and for server-side analysis.
      }
    } catch (_) {
      // OfflineAudioContext not available or blocked
      base.shields_active = true;
      base.blocked_vendors.push('audio-api-blocked');
    }
  })();

  // ── 6. Battery API (Brave blocks entirely) ────────────────────────────────
  // Real Chrome: navigator.getBattery() resolves with a BatteryManager.
  // Brave: getBattery is undefined — blocked to prevent fingerprinting via charge level.
  // This is one of the most reliable Brave signals when scripts do load.
  if (!navigator.getBattery) {
    base.shields_active = true;
    base.blocked_vendors.push('battery-api-blocked');
  } else {
    try {
      const battery = await navigator.getBattery();
      // If we got here, battery API is live — not Brave Shields
      base.battery_level = battery.level;   // send to Tealium (not PII)
    } catch (_) {
      base.shields_active = true;
      base.blocked_vendors.push('battery-api-blocked');
    }
  }

  // ── 7. WebRTC local IP (Brave blocks STUN leak) ───────────────────────────
  // Real Chrome: RTCPeerConnection + STUN resolves local IPs via ICE candidates.
  // Brave: RTCPeerConnection exists but ICE candidates never expose local IP —
  //   the candidate line reads "0.0.0.0" or never fires for host candidates.
  // We detect this without leaking real IP by checking if any host candidate fires.
  await (async () => {
    try {
      const pc = new RTCPeerConnection({
        iceServers: [{ urls: 'stun:stun.l.google.com:19302' }]
      });
      pc.createDataChannel('');
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);

      await new Promise((resolve) => {
        const timer = setTimeout(() => { pc.close(); resolve(); }, 1500);
        pc.onicecandidate = (e) => {
          if (!e.candidate) return;
          const sdp = e.candidate.candidate;
          // Host candidate with a real local IP (192.168.x.x, 10.x.x.x, 172.x.x.x, ::1)
          const hasLocalIP = /typ host/.test(sdp) && !/0\.0\.0\.0/.test(sdp);
          if (!hasLocalIP && /typ host/.test(sdp)) {
            // Host candidate exists but IP is masked
            base.shields_active = true;
            base.blocked_vendors.push('webrtc-ip-masked');
          }
          clearTimeout(timer);
          pc.close();
          resolve();
        };
      });
    } catch (_) {
      // RTCPeerConnection blocked or unavailable
      base.shields_active = true;
      base.blocked_vendors.push('webrtc-blocked');
    }
  })();

  // ── 8. Performance timing precision ──────────────────────────────────────
  // Real Chrome: performance.now() has sub-millisecond resolution (~5μs).
  // Brave: reduces to 100μs. Firefox ETP Strict: reduces to 1ms (100x coarser).
  // We detect reduced precision by sampling rapidly and checking smallest delta.
  (() => {
    const samples = [];
    for (let i = 0; i < 50; i++) samples.push(performance.now());
    const deltas = [];
    for (let i = 1; i < samples.length; i++) {
      const d = samples[i] - samples[i - 1];
      if (d > 0) deltas.push(d);
    }
    if (deltas.length > 0) {
      const minDelta = Math.min(...deltas);
      base.perf_timer_precision_ms = minDelta.toFixed(6);
      if (minDelta >= 0.1) {
        // 100μs or coarser = Brave standard; ≥1ms = Firefox ETP strict
        base.shields_active = true;
        base.blocked_vendors.push(minDelta >= 1 ? 'perf-timer-1ms' : 'perf-timer-100us');
      }
    }
  })();

  // ── 9. Plugin / MIME enumeration ──────────────────────────────────────────
  // Brave returns empty navigator.plugins and navigator.mimeTypes.
  // Real Chrome has a few entries (PDF viewer, Chrome PDF plugin).
  if (navigator.plugins.length === 0 && navigator.mimeTypes.length === 0) {
    base.shields_active = true;
    base.blocked_vendors.push('plugins-hidden');
  }

  // ── 10. navigator jitter (Brave aggressive fingerprinting) ───────────────
  // Brave randomizes hardwareConcurrency and deviceMemory each session.
  const stdConcurrency = [1, 2, 4, 6, 8, 10, 12, 16, 20, 24, 28, 32, 36, 40, 48, 56, 64, 96, 128];
  const hc = navigator.hardwareConcurrency;
  if (hc && !stdConcurrency.includes(hc)) {
    base.shields_active = true;
    base.blocked_vendors.push('hw-concurrency-jitter');
  }

  // ── 11. Safari ITP ────────────────────────────────────────────────────────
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

  // ── 12. Generic tracker-block probe ──────────────────────────────────────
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

  // ── 13. Forget Me / ephemeral — escalate to shields_active ──────────────
  if (forgetMe && !base.shields_active) {
    base.shields_active = true;
    base.blocked_vendors.push('ephemeral-storage');
    if (base.browser_name === 'unknown') base.browser_name = 'Brave-ForgetMe';
  }

  // ── Classify Brave shield level from all signals ──────────────────────────
  // Signals present in each level:
  //   standard:               brave-shields, battery-api-blocked, plugins-hidden, perf-timer-100us
  //   aggressive:             + canvas-fingerprint-noise, webgl-renderer-blocked, audio-noise, webrtc-ip-masked
  //   aggressive+forget-me:   + ephemeral-storage, no-cookie
  if (base.browser_name === 'Brave' || base.blocked_vendors.some(v =>
    v.startsWith('canvas') || v.startsWith('webgl') || v.startsWith('battery') ||
    v.startsWith('audio') || v.startsWith('webrtc') || v.startsWith('plugins')
  )) {
    const v = base.blocked_vendors;
    const hasAggressiveFP = v.some(x => x.startsWith('canvas') || x.startsWith('webgl') || x.includes('webrtc-ip'));
    const hasAudio        = v.some(x => x.startsWith('audio'));
    const hasForget       = forgetMe || v.includes('ephemeral-storage');
    const hasStandard     = v.some(x => x === 'battery-api-blocked' || x === 'plugins-hidden' || x === 'brave-shields');

    if (hasAggressiveFP && hasForget) {
      base.brave_shield_level = 'aggressive+forget-me';
    } else if (hasAggressiveFP) {
      base.brave_shield_level = 'aggressive';
    } else if (hasStandard) {
      base.brave_shield_level = 'standard';
    }
    base.fingerprint_signals_count = v.length;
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
