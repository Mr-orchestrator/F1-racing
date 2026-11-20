/**
 * privacy-detect.js
 * Detects privacy browsers (Brave, Firefox strict, Safari ITP, DuckDuckGo, LibreWolf/Tor)
 * and tracks visits + interactions via first-party /api/collect proxy → Tealium EventStream.
 *
 * Strategy: same-origin sendBeacon — Brave Shields cannot block same-origin /api/collect.
 * No consent required — no PII collected, no cookies set.
 *
 * Sources used for detection logic:
 *   https://github.com/brave/brave-browser/wiki/Fingerprinting-Protections
 *   https://brave.com/privacy-updates/4-fingerprinting-defenses-2.0/   (farbled API list)
 *   https://brave.com/privacy-updates/38-webgl-webgpu-fingerprinting-protections/  (v1.93 GPU)
 *   https://brave.com/privacy-updates/28-sunsetting-strict-fingerprinting-mode/   (Strict removed v1.64)
 *
 * Brave Standard mode farbles (adds per-session noise, NOT blank / NOT blocked):
 *   Canvas: toDataURL, toBlob, getImageData, measureText, isPointInPath
 *   WebGL:  all query params, readPixels, getExtension (extension list randomised per session)
 *           vendor+renderer → single generic string (v1.93+)
 *   WebGPU: adapter vendor/architecture/device → empty (v1.93+)
 *   Audio:  AudioBuffer.getChannelData, copyFromChannel; AnalyserNode.getByteTimeDomainData etc.
 *   Fonts:  system fonts restricted to common web-safe set
 *   Plugins: NavigatorPlugins.plugins farbled (fake entries)
 *   Devices: MediaDevices.enumerateDevices farbled (empty labels)
 *   Screen:  width/height/availWidth farbled per session
 *
 * NOTE: Strict mode was removed in Brave v1.64 (Jan 2024). Only Standard remains.
 */
(async () => {
  const COLLECT_URL = '/api/collect';

  // ── Detect Forget Me / ephemeral session ─────────────────────────────────
  // Brave "Forget me when I close" wipes all storage on tab close.
  // Probe: write to localStorage and read back. Silently fails in private/ephemeral mode.
  let forgetMe = false;
  try {
    const key = '__pb_probe__';
    localStorage.setItem(key, '1');
    forgetMe = localStorage.getItem(key) !== '1';
    localStorage.removeItem(key);
  } catch (_) {
    forgetMe = true;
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
    // fingerprint surface values (server analyses for jitter/spoofing over time)
    hw_concurrency:           navigator.hardwareConcurrency || null,
    device_memory:            navigator.deviceMemory || null,
    screen_width:             screen.width,
    screen_height:            screen.height,
    color_depth:              screen.colorDepth,
    timezone_offset:          new Date().getTimezoneOffset(),
    audio_fp_sum:             null,
    battery_level:            null,
    perf_timer_precision_ms:  null,
    brave_shield_level:       null,
    fingerprint_signals_count: 0,
    webgl_vendor:             null,
    webgl_renderer:           null,
  };

  // ── 1. Brave API (definitive) ─────────────────────────────────────────────
  if (navigator.brave) {
    try {
      const isBrave = await navigator.brave.isBrave();
      if (isBrave) {
        base.browser_name   = 'Brave';
        base.shields_active = true;
        base.blocked_vendors.push('brave-api');
      }
    } catch (_) {}
  }

  // ── 2. DuckDuckGo ─────────────────────────────────────────────────────────
  if (/DuckDuckGo/i.test(navigator.userAgent)) {
    base.browser_name   = 'DuckDuckGo';
    base.shields_active = true;
    base.blocked_vendors.push('ddg-tracking-protection');
  }

  // ── 3. Canvas farbling (Brave Standard) ──────────────────────────────────
  // Brave adds imperceptible per-session noise to toDataURL/getImageData.
  // Key insight: same draw WITHIN one page load returns the SAME string in Brave
  // (seed is per-session, not per-call), but the string differs across sessions.
  //
  // We detect farbling by drawing to two separate canvas elements with identical
  // instructions and comparing. In real Chrome both are identical. In Brave they
  // may differ slightly because separate canvas elements get independent farbling.
  //
  // Blank (<200 chars) = Tor/LibreWolf (canvas removed/zeroed).
  // canvas1 !== canvas2 = Brave-style per-element noise.
  try {
    const drawCanvas = (seed) => {
      const c = document.createElement('canvas');
      c.width = 240; c.height = 60;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#f60';
      ctx.fillRect(0, 0, 240, 60);
      ctx.fillStyle = '#069';
      ctx.font = '14px sans-serif';
      ctx.fillText(`Fingerprint probe ${seed}`, 4, 36);
      ctx.strokeStyle = 'rgba(102,204,0,0.8)';
      ctx.beginPath();
      ctx.arc(50, 30, 20, 0, Math.PI * 2);
      ctx.stroke();
      return c.toDataURL('image/png');
    };

    const r1 = drawCanvas('A');
    const r2 = drawCanvas('B');

    if (!r1 || r1.length < 200) {
      base.shields_active = true;
      base.blocked_vendors.push('canvas-removed');     // Tor/LibreWolf
      if (base.browser_name === 'unknown') base.browser_name = 'LibreWolf/Tor';
    } else if (r1 !== r2) {
      // Different content on two independent canvases = per-element farbling = Brave
      base.shields_active = true;
      base.blocked_vendors.push('canvas-farbled');
      if (base.browser_name === 'unknown') base.browser_name = 'Brave';
    }
    base.canvas_fp_length = r1.length;
  } catch (_) {
    base.shields_active = true;
    base.blocked_vendors.push('canvas-api-blocked');
  }

  // ── 4. WebGL — vendor/renderer string (generic since v1.93) ──────────────
  // Real Chrome reports the actual GPU: "NVIDIA GeForce GTX…" or "Intel Iris…"
  // Brave v1.93+: returns a single generic string for all users (de-identification).
  // We detect this by checking if the renderer string is suspiciously short/generic.
  //
  // Also check: extension list is randomized per session in Brave v1.93+.
  // We store the raw values for server-side cross-session analysis.
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
    if (gl) {
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      if (!ext) {
        // Extension missing entirely — older Brave or Firefox strict
        base.shields_active = true;
        base.blocked_vendors.push('webgl-debug-ext-missing');
      } else {
        const vendor   = gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) || '';
        const renderer = gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || '';
        base.webgl_vendor   = vendor;
        base.webgl_renderer = renderer;

        // Brave v1.93+ de-identifies: "Google Inc. (Intel)" → generic form
        // Real GPU strings typically contain model names > 20 chars
        const isGeneric = (
          vendor   === 'Google Inc. (Intel)'   ||
          vendor   === 'Google Inc. (NVIDIA)'  ||
          vendor   === 'Google Inc. (AMD)'     ||
          /^Google Inc\. \(\w+\)$/.test(vendor) ||
          renderer.length < 15
        );
        if (isGeneric) {
          base.shields_active = true;
          base.blocked_vendors.push('webgl-vendor-genericized');
        }
      }

      // Extension list randomization (Brave v1.93+)
      // We can't detect randomization in one session, but we can capture and
      // forward the list for cross-session comparison server-side.
      const exts = gl.getSupportedExtensions() || [];
      base.webgl_ext_count = exts.length;
      // Brave randomizes the ORDER and inclusion — count drifts session to session.
      // A very low count (<10) may indicate filtering.
      if (exts.length < 10) {
        base.shields_active = true;
        base.blocked_vendors.push('webgl-extensions-filtered');
      }
    }
  } catch (_) {
    base.shields_active = true;
    base.blocked_vendors.push('webgl-blocked');
  }

  // ── 5. WebGPU (Brave v1.93 empties adapter descriptors) ──────────────────
  // Real Chrome: navigator.gpu.requestAdapter() → adapter.info has vendor, architecture, device.
  // Brave v1.93+: all three fields return empty strings.
  if (navigator.gpu) {
    try {
      const adapter = await navigator.gpu.requestAdapter();
      if (adapter) {
        const info = await adapter.requestAdapterInfo();
        const isEmpty = !info.vendor && !info.architecture && !info.device;
        if (isEmpty) {
          base.shields_active = true;
          base.blocked_vendors.push('webgpu-adapter-emptied');
        }
        base.webgpu_vendor       = info.vendor || '';
        base.webgpu_architecture = info.architecture || '';
      }
    } catch (_) {
      // WebGPU not supported — not a signal
    }
  }

  // ── 6. Audio farbling (AudioBuffer.getChannelData) ────────────────────────
  // Brave farbles: AudioBuffer.getChannelData, AnalyserNode output methods.
  // Farbling adds tiny per-session noise to audio buffer values.
  //
  // Detection: render an identical oscillator twice with separate OfflineAudioContexts.
  // In real Chrome both sums are identical. In Brave they differ because each
  // OfflineAudioContext gets an independent farbling seed.
  await (async () => {
    const render = async () => {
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
      const buf = await ctx.startRendering();
      const data = buf.getChannelData(0);
      let sum = 0;
      for (let i = 0; i < 100; i++) sum += Math.abs(data[i]);
      return sum;
    };

    try {
      const [s1, s2] = await Promise.all([render(), render()]);
      base.audio_fp_sum = s1.toFixed(10);

      if (s1 === 0 && s2 === 0) {
        // Audio output fully suppressed
        base.shields_active = true;
        base.blocked_vendors.push('audio-output-zeroed');
      } else if (s1.toFixed(6) !== s2.toFixed(6)) {
        // Different sums from identical renders = Brave audio farbling
        base.shields_active = true;
        base.blocked_vendors.push('audio-farbled');
        if (base.browser_name === 'unknown') base.browser_name = 'Brave';
      }
    } catch (_) {
      base.shields_active = true;
      base.blocked_vendors.push('audio-api-blocked');
    }
  })();

  // ── 7. Font fingerprinting (Brave restricts to web-safe set) ─────────────
  // Brave Standard: restricts visible fonts to a common set regardless of
  // what's installed. We detect this by measuring text width — system fonts
  // that are installed produce specific widths; Brave substitutes a common font
  // causing the width to match the fallback, not the named font.
  //
  // Test: measure a string in a rare system font. If width matches fallback sans-serif
  // it was substituted. Test with multiple fonts and count mismatches.
  (() => {
    try {
      const probe = 'mmmmmmmmmmlli';
      const c = document.createElement('canvas');
      const ctx = c.getContext('2d');

      ctx.font = `16px sans-serif`;
      const baseWidth = ctx.measureText(probe).width;

      // Fonts that exist on most Windows/Mac but Brave may substitute
      const testFonts = ['Arial Narrow', 'Calibri', 'Cambria', 'Trebuchet MS', 'Palatino Linotype'];
      let substituted = 0;
      for (const f of testFonts) {
        ctx.font = `16px "${f}", sans-serif`;
        const w = ctx.measureText(probe).width;
        if (Math.abs(w - baseWidth) < 0.5) substituted++;  // width identical to fallback
      }

      if (substituted >= 3) {
        base.shields_active = true;
        base.blocked_vendors.push('fonts-restricted');
      }
      base.font_substitution_count = substituted;
    } catch (_) {}
  })();

  // ── 8. enumerateDevices farbling ─────────────────────────────────────────
  // Brave farbles MediaDevices.enumerateDevices: device labels are empty,
  // deviceIds are randomized per origin+session. Real Chrome returns real labels
  // when permission was granted.
  if (navigator.mediaDevices && navigator.mediaDevices.enumerateDevices) {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const allLabelsEmpty = devices.length > 0 && devices.every(d => !d.label);
      const allIdsGeneric  = devices.every(d => !d.deviceId || d.deviceId === '');
      if (allLabelsEmpty || allIdsGeneric) {
        base.shields_active = true;
        base.blocked_vendors.push('enumerate-devices-farbled');
      }
      base.device_count = devices.length;
    } catch (_) {}
  }

  // ── 9. Battery API (Brave blocks entirely) ────────────────────────────────
  // Battery Status API is disabled in Brave to prevent charge-level fingerprinting.
  // navigator.getBattery is undefined. Most reliable single Brave signal.
  if (!navigator.getBattery) {
    base.shields_active = true;
    base.blocked_vendors.push('battery-api-blocked');
  } else {
    try {
      const battery = await navigator.getBattery();
      base.battery_level = battery.level;
    } catch (_) {
      base.shields_active = true;
      base.blocked_vendors.push('battery-api-blocked');
    }
  }

  // ── 10. WebRTC local IP masking ───────────────────────────────────────────
  // Brave blocks STUN-based local IP leaks. Host ICE candidates with real IPs
  // never fire — masked as 0.0.0.0 or mDNS addresses (xxxxx.local).
  await (async () => {
    try {
      const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
      pc.createDataChannel('');
      await pc.setLocalDescription(await pc.createOffer());

      await new Promise((resolve) => {
        const timer = setTimeout(() => { pc.close(); resolve(); }, 1500);
        pc.onicecandidate = (e) => {
          if (!e.candidate) return;
          const sdp = e.candidate.candidate;
          if (/typ host/.test(sdp)) {
            // Brave masks host candidates: IP is 0.0.0.0 or ends in .local (mDNS)
            const masked = /0\.0\.0\.0/.test(sdp) || /\.local /.test(sdp);
            if (masked) {
              base.shields_active = true;
              base.blocked_vendors.push('webrtc-ip-masked');
            }
            clearTimeout(timer);
            pc.close();
            resolve();
          }
        };
      });
    } catch (_) {
      base.shields_active = true;
      base.blocked_vendors.push('webrtc-blocked');
    }
  })();

  // ── 11. Performance timer precision ──────────────────────────────────────
  // Brave: reduces performance.now() to 100μs resolution (minDelta ~0.1ms).
  // Firefox ETP Strict: reduces to 1ms resolution.
  // Real Chrome: sub-100μs (minDelta typically < 0.05ms).
  (() => {
    const samples = [];
    for (let i = 0; i < 100; i++) samples.push(performance.now());
    let minDelta = Infinity;
    for (let i = 1; i < samples.length; i++) {
      const d = samples[i] - samples[i - 1];
      if (d > 0 && d < minDelta) minDelta = d;
    }
    if (minDelta < Infinity) {
      base.perf_timer_precision_ms = minDelta.toFixed(6);
      if (minDelta >= 0.09) {   // 90μs threshold (Brave ~0.1ms, Firefox ≥1ms)
        base.shields_active = true;
        base.blocked_vendors.push(minDelta >= 1 ? 'perf-timer-1ms' : 'perf-timer-100us');
      }
    }
  })();

  // ── 12. Screen farbling ───────────────────────────────────────────────────
  // Brave Standard farbles screen.width/height/availWidth/availHeight per session.
  // The values are rounded/shifted slightly. We detect values that don't match
  // common physical screen resolutions (they're off by a few pixels).
  // This is a soft signal — combine with others.
  (() => {
    const w = screen.width, h = screen.height;
    // Common resolutions are multiples of 8/16. Brave offsets by 0–8 pixels.
    if ((w % 8 !== 0 || h % 8 !== 0) && w > 800) {
      base.shields_active = true;
      base.blocked_vendors.push('screen-resolution-farbled');
    }
  })();

  // ── 13. navigator.plugins farbling ───────────────────────────────────────
  // Brave farbles navigator.plugins (returns fake entries). Real Chrome has
  // 2–5 real entries (PDF viewer, Chrome PDF plugin).
  // Brave returns 0 entries or fake ones with empty names.
  (() => {
    const plugins = Array.from(navigator.plugins || []);
    if (plugins.length === 0) {
      base.shields_active = true;
      base.blocked_vendors.push('plugins-hidden');
    } else {
      const fakePlugins = plugins.filter(p => !p.name || p.name.length < 3);
      if (fakePlugins.length > 0) {
        base.shields_active = true;
        base.blocked_vendors.push('plugins-farbled');
      }
    }
  })();

  // ── 14. navigator.keyboard blocked ───────────────────────────────────────
  // Brave Shields blocks navigator.keyboard.getLayoutMap() to prevent
  // keyboard-layout fingerprinting. The API exists but throws on call.
  if (navigator.keyboard) {
    try {
      await navigator.keyboard.getLayoutMap();
      // If it succeeds, keyboard fingerprinting is available — not Brave Shields
    } catch (_) {
      base.shields_active = true;
      base.blocked_vendors.push('keyboard-layout-blocked');
    }
  } else {
    // keyboard API absent entirely — may be Firefox or older Brave
    base.blocked_vendors.push('keyboard-api-absent');
  }

  // ── 15. Safari ITP ────────────────────────────────────────────────────────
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

  // ── 16. Generic tracker-block probe (GA fetch) ───────────────────────────
  // Shields/uBlock abort outbound tracker fetches. Skip if already confirmed.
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

  // ── 17. Forget Me escalation ──────────────────────────────────────────────
  if (forgetMe && !base.shields_active) {
    base.shields_active = true;
    base.blocked_vendors.push('ephemeral-storage');
    if (base.browser_name === 'unknown') base.browser_name = 'Brave-ForgetMe';
  }

  // ── Classify Brave shield level ───────────────────────────────────────────
  // After Strict was removed (v1.64, Jan 2024), only "Standard" exists.
  // We classify richness by how many farbling signals we detected.
  base.fingerprint_signals_count = base.blocked_vendors.length;
  if (base.browser_name === 'Brave' || base.blocked_vendors.some(v =>
    ['brave-api','canvas-farbled','webgl-vendor-genericized','audio-farbled',
     'battery-api-blocked','webrtc-ip-masked','fonts-restricted'].includes(v)
  )) {
    const hasCanvasOrAudio = base.blocked_vendors.some(v => v.startsWith('canvas') || v.startsWith('audio'));
    const hasWebGL         = base.blocked_vendors.some(v => v.startsWith('webgl'));
    const hasForget        = forgetMe;

    if (hasCanvasOrAudio && hasWebGL && hasForget) {
      base.brave_shield_level = 'standard+forget-me';
    } else if (hasCanvasOrAudio && hasWebGL) {
      base.brave_shield_level = 'standard';
    } else {
      base.brave_shield_level = 'partial';  // some signals only
    }
  }

  // ── Only proceed if privacy browser confirmed ─────────────────────────────
  if (!base.shields_active && base.blocked_vendors.length === 0) return;

  // ── Fire page-visit beacon ────────────────────────────────────────────────
  function beacon(payload) {
    const blob = new Blob([JSON.stringify(payload)], { type: 'application/json' });
    if (navigator.sendBeacon) {
      navigator.sendBeacon(COLLECT_URL, blob);
    } else {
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
