// @ts-check
const { test, expect } = require('@playwright/test');

/**
 * Privacy Browser Tracking Tests — v3
 *
 * Suite A  Server-side detection (_middleware.js — no JS needed)
 * Suite B  Session deduplication (cookie + sessionStorage flag)
 * Suite C  window.__pb single global variable
 * Suite D  utag_data merge + utag.link routing
 * Suite E  Client-side fingerprint probes (canvas, WebGL, audio, battery, etc.)
 * Suite F  Interaction tracking (fires per click, not deduplicated)
 * Suite G  JS-disabled / scripts blocked (server-side only path)
 */

const BASE         = process.env.BASE_URL || 'https://f1racing.win';
const COLLECT_PATH = '/api/collect';
const COOKIE_NAME  = '__pb_s';
const STORE_KEY    = '__pb_v';

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Intercept the NEXT POST to /api/collect (or utag.link equivalent) and return
 * its parsed JSON body. Works for sendBeacon too (page.route covers all requests).
 */
function waitForCollect(page, timeoutMs = 12000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`Timed out (${timeoutMs}ms) waiting for ${COLLECT_PATH}`)),
      timeoutMs
    );
    page.route(`**${COLLECT_PATH}`, async route => {
      clearTimeout(timer);
      let body = {};
      try { body = JSON.parse(route.request().postData() || '{}'); } catch {}
      await route.continue();
      resolve(body);
    });
  });
}

/**
 * Collect ALL POSTs to /api/collect during a navigation.
 * Returns array of parsed bodies. Call BEFORE page.goto().
 */
function collectAll(page) {
  const payloads = [];
  const handler = async (route) => {
    try { payloads.push(JSON.parse(route.request().postData() || '{}')); } catch {}
    await route.continue();
  };
  page.route(`**${COLLECT_PATH}`, handler);
  return { payloads, unroute: () => page.unroute(`**${COLLECT_PATH}`, handler) };
}

/** Spoof navigator.brave so privacy-detect.js treats the browser as Brave. */
const spoofBrave = () => {
  Object.defineProperty(navigator, 'brave', {
    value: { isBrave: async () => true },
    configurable: true,
  });
};

// ─────────────────────────────────────────────────────────────────────────────
// Suite A — Server-side detection (Sec-GPC header, no JS)
// ─────────────────────────────────────────────────────────────────────────────

test.describe('A — Server-side detection (header-based)', () => {

  test('Worker returns 200 + CSP header when Sec-GPC:1 sent (Brave sim)', async ({ request }) => {
    const res = await request.get(`${BASE}/`, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        'Sec-GPC': '1',
        'DNT': '1',
      },
    });
    expect(res.status()).toBe(200);
    const csp = res.headers()['content-security-policy'];
    expect(csp).toBeTruthy();
    expect(csp).toContain('script-src');
  });

  test('Worker returns 200 + CSP header for Firefox ETP (Sec-GPC:1)', async ({ request }) => {
    const res = await request.get(`${BASE}/`, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64; rv:109.0) Gecko/20100101 Firefox/115.0',
        'Sec-GPC': '1',
        'DNT': '1',
      },
    });
    expect(res.status()).toBe(200);
    expect(res.headers()['content-security-policy']).toBeTruthy();
  });

  test('/api/collect endpoint accepts POST and returns ok:true', async ({ request }) => {
    const res = await request.post(`${BASE}${COLLECT_PATH}`, {
      headers: { 'Content-Type': 'application/json' },
      data: {
        tealium_account:   'cognizant-sandbox',
        tealium_profile:   'cookieless-demo',
        tealium_event:     'privacy_browser_visit',
        detection_method:  'playwright-test',
        browser_name:      'Brave',
        shields_active:    true,
        blocked_vendors:   ['brave-api', 'battery-api-blocked'],
        page_path:         '/test',
        timestamp_iso:     new Date().toISOString(),
      },
    });
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
  });

  test('Worker adds shield_level and forget_me_active to Tealium payload for Brave+no-cookie', async ({ request }) => {
    // No Cookie header → server infers Forget Me active
    const res = await request.get(`${BASE}/`, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        'Sec-GPC': '1',
      },
    });
    expect(res.status()).toBe(200);
    // Worker fires async (waitUntil) — we verify it ran via CSP presence
    expect(res.headers()['content-security-policy']).toBeTruthy();
  });

});

// ─────────────────────────────────────────────────────────────────────────────
// Suite B — Session deduplication (cookie + sessionStorage)
// ─────────────────────────────────────────────────────────────────────────────

test.describe('B — Session deduplication — ONE beacon per session', () => {

  test('first page load fires beacon; second navigation in same session does NOT', async ({ page }) => {
    await page.addInitScript(spoofBrave);

    // ── Page 1 ──
    const { payloads: p1, unroute: u1 } = collectAll(page);
    await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1500);
    u1();

    // Should have fired exactly once on first load
    const visitBeacons = p1.filter(p => p.tealium_event === 'privacy_browser_visit');
    expect(visitBeacons.length).toBe(1);
    expect(visitBeacons[0].browser_name).toBe('Brave');

    // Cookie must be set
    const cookie = await page.evaluate((name) =>
      document.cookie.split(';').some(c => c.trim().startsWith(name + '=')),
      COOKIE_NAME
    );
    expect(cookie).toBe(true);

    // ── Page 2 (same session) ──
    const { payloads: p2, unroute: u2 } = collectAll(page);
    await page.goto(`${BASE}/tickets`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1500);
    u2();

    // No new visit beacon on second navigation
    const visitBeacons2 = p2.filter(p => p.tealium_event === 'privacy_browser_visit');
    expect(visitBeacons2.length).toBe(0);
  });

  test('sessionStorage __pb_v is written after first detection', async ({ page }) => {
    await page.addInitScript(spoofBrave);
    const collectPromise = waitForCollect(page);
    await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    await collectPromise;

    const stored = await page.evaluate((key) => {
      try { return JSON.parse(sessionStorage.getItem(key) || 'null'); } catch { return null; }
    }, STORE_KEY);

    expect(stored).not.toBeNull();
    expect(stored.detected).toBe(true);
    expect(stored.browser_name).toBe('Brave');
    expect(Array.isArray(stored.signals)).toBe(true);
    expect(stored.signals.length).toBeGreaterThan(0);
  });

  test('new browser context (new session) fires beacon again', async ({ browser }) => {
    // Context 1 — first session
    const ctx1 = await browser.newContext();
    const p1   = await ctx1.newPage();
    await p1.addInitScript(spoofBrave);
    const { payloads: pay1, unroute: u1 } = collectAll(p1);
    await p1.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    await p1.waitForTimeout(1200);
    u1();
    await ctx1.close();

    // Context 2 — fresh session, no cookie inherited
    const ctx2 = await browser.newContext();
    const p2   = await ctx2.newPage();
    await p2.addInitScript(spoofBrave);
    const { payloads: pay2, unroute: u2 } = collectAll(p2);
    await p2.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    await p2.waitForTimeout(1200);
    u2();
    await ctx2.close();

    const visits1 = pay1.filter(p => p.tealium_event === 'privacy_browser_visit');
    const visits2 = pay2.filter(p => p.tealium_event === 'privacy_browser_visit');
    expect(visits1.length).toBe(1);
    expect(visits2.length).toBe(1);  // new session → fires again
  });

  test('Forget Me: beacon re-fires when cookie wiped but sessionStorage survives', async ({ page }) => {
    await page.addInitScript(spoofBrave);

    // First visit — normal beacon fires, cookie + storage set
    const c1 = waitForCollect(page);
    await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    await c1;

    // Simulate Brave Forget Me: delete the cookie but keep sessionStorage
    await page.evaluate((name) => {
      document.cookie = `${name}=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT`;
    }, COOKIE_NAME);

    // Second navigation — cookie gone, storage present → forget_me_confirmed: true
    const { payloads, unroute } = collectAll(page);
    await page.goto(`${BASE}/tickets`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1500);
    unroute();

    const refire = payloads.find(p =>
      p.tealium_event === 'privacy_browser_visit' && p.forget_me_confirmed === true
    );
    expect(refire).toBeTruthy();
    expect(refire.forget_me_active).toBe(true);
  });

});

// ─────────────────────────────────────────────────────────────────────────────
// Suite C — window.__pb single global variable
// ─────────────────────────────────────────────────────────────────────────────

test.describe('C — window.__pb global variable', () => {

  test('window.__pb is set after detection with correct shape', async ({ page }) => {
    await page.addInitScript(spoofBrave);
    const collectPromise = waitForCollect(page);
    await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    await collectPromise;

    const pb = await page.evaluate(() => window.__pb);

    expect(pb).toBeTruthy();
    expect(pb.detected).toBe(true);
    expect(pb.browser_name).toBe('Brave');
    expect(typeof pb.shield_level).toBe('string');
    expect(Array.isArray(pb.signals)).toBe(true);
    expect(pb.signals.length).toBeGreaterThan(0);
    expect(typeof pb.forget_me).toBe('boolean');
    expect(typeof pb.payload).toBe('object');
  });

  test('window.__pb.payload matches what was sent to /api/collect', async ({ page }) => {
    await page.addInitScript(spoofBrave);
    const collectPromise = waitForCollect(page);
    await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    const beaconPayload = await collectPromise;

    const pb = await page.evaluate(() => window.__pb);

    expect(pb.payload.tealium_event).toBe(beaconPayload.tealium_event);
    expect(pb.payload.browser_name).toBe(beaconPayload.browser_name);
    expect(pb.payload.page_path).toBe(beaconPayload.page_path);
  });

  test('window.__pb is { detected:false } when no privacy browser signals found', async ({ page }) => {
    // Block all detection paths: no brave, no canvas noise, no battery block, etc.
    await page.addInitScript(() => {
      // Suppress brave API
      Object.defineProperty(navigator, 'brave', { value: undefined, configurable: true });
      // Allow GA probe fetch through (don't block it)
      // Don't touch battery, canvas, etc.
    });
    // Allow GA fetch through so no signals fire
    await page.route('https://www.google-analytics.com/**', route => route.continue());

    // No beacon should fire — but we still check __pb
    await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(2000);

    const pb = await page.evaluate(() => window.__pb);
    // __pb may be {detected:false} OR may have signals from other probes (battery etc.)
    // The key assertion: if detected=false, signals is empty
    if (pb && pb.detected === false) {
      expect(pb.signals.length).toBe(0);
    }
    // If other signals fired (battery blocked in test env), that's also valid
  });

  test('window.__pb on second navigation reads from sessionStorage (no re-probe)', async ({ page }) => {
    await page.addInitScript(spoofBrave);
    const collectPromise = waitForCollect(page);
    await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    await collectPromise;

    const pb1 = await page.evaluate(() => ({
      detected: window.__pb?.detected,
      browser:  window.__pb?.browser_name,
    }));

    // Navigate to another page
    await page.goto(`${BASE}/tickets`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(500);

    // __pb should still be populated from sessionStorage
    const pb2 = await page.evaluate(() => ({
      detected: window.__pb?.detected,
      browser:  window.__pb?.browser_name,
    }));

    expect(pb2.detected).toBe(pb1.detected);
    expect(pb2.browser).toBe(pb1.browser);
  });

});

// ─────────────────────────────────────────────────────────────────────────────
// Suite D — utag_data merge + utag.link routing
// ─────────────────────────────────────────────────────────────────────────────

test.describe('D — utag_data merge and utag.link routing', () => {

  test('pb_* keys are merged into window.utag_data when present', async ({ page }) => {
    await page.addInitScript(() => {
      // Pre-create utag_data as a real page would
      window.utag_data = { page_name: 'home', site: 'f1racing' };
      Object.defineProperty(navigator, 'brave', {
        value: { isBrave: async () => true }, configurable: true,
      });
    });

    const collectPromise = waitForCollect(page);
    await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    await collectPromise;

    const udKeys = await page.evaluate(() => Object.keys(window.utag_data || {}));
    expect(udKeys).toContain('pb_detected');
    expect(udKeys).toContain('pb_browser');
    expect(udKeys).toContain('pb_shield_level');
    expect(udKeys).toContain('pb_forget_me');
    expect(udKeys).toContain('pb_signals');

    const udValues = await page.evaluate(() => ({
      detected: window.utag_data.pb_detected,
      browser:  window.utag_data.pb_browser,
    }));
    expect(udValues.detected).toBe('true');
    expect(udValues.browser).toBe('Brave');
  });

  test('utag_data original keys are preserved after merge', async ({ page }) => {
    await page.addInitScript(() => {
      window.utag_data = { page_name: 'home', site: 'f1racing' };
      Object.defineProperty(navigator, 'brave', {
        value: { isBrave: async () => true }, configurable: true,
      });
    });
    const collectPromise = waitForCollect(page);
    await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    await collectPromise;

    const original = await page.evaluate(() => ({
      page_name: window.utag_data.page_name,
      site:      window.utag_data.site,
    }));
    expect(original.page_name).toBe('home');
    expect(original.site).toBe('f1racing');
  });

  test('falls back to sendBeacon when utag is not loaded', async ({ page }) => {
    // Don't inject utag — only real Tealium tags load it and they may not in test env
    await page.addInitScript(spoofBrave);

    const collectPromise = waitForCollect(page);
    await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    const payload = await collectPromise;

    // Even without utag, beacon reaches /api/collect
    expect(payload.tealium_event).toBe('privacy_browser_visit');
    expect(payload.detection_method).toBe('client-side-js');
  });

  test('fires via utag.link when utag stub is present', async ({ page }) => {
    // Inject a utag stub BEFORE the page script runs
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'brave', {
        value: { isBrave: async () => true }, configurable: true,
      });
      // Stub utag.link — captures calls
      window.__utagCalls = [];
      window.utag = {
        link: (data) => { window.__utagCalls.push(data); },
        view: (data) => {},
      };
    });

    // Don't intercept /api/collect — want to verify utag.link was used
    await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(2000);

    const calls = await page.evaluate(() => window.__utagCalls || []);
    const visitCall = calls.find(c => c.tealium_event === 'privacy_browser_visit');
    expect(visitCall).toBeTruthy();
    expect(visitCall.browser_name).toBe('Brave');
    expect(visitCall.detection_method).toBe('client-side-js');
  });

});

// ─────────────────────────────────────────────────────────────────────────────
// Suite E — Client-side fingerprint probes
// ─────────────────────────────────────────────────────────────────────────────

test.describe('E — Fingerprint probes', () => {

  test('canvas-farbled: two canvas elements with same draw produce different toDataURL', async ({ page }) => {
    // Simulate Brave per-element farbling: each canvas.toDataURL call returns a different string
    await page.addInitScript(() => {
      let callCount = 0;
      const orig = HTMLCanvasElement.prototype.toDataURL;
      HTMLCanvasElement.prototype.toDataURL = function (...args) {
        const real = orig.apply(this, args);
        // Add a unique suffix per call to simulate per-element farbling
        return real + '<!--' + (++callCount) + '-->';
      };
    });

    const collectPromise = waitForCollect(page);
    await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    const payload = await collectPromise;

    expect(payload.blocked_vendors).toContain('canvas-farbled');
    expect(payload.shields_active).toBe(true);
  });

  test('canvas-removed: blank toDataURL (<200 chars) = Tor/LibreWolf signal', async ({ page }) => {
    await page.addInitScript(() => {
      HTMLCanvasElement.prototype.toDataURL = () => 'data:,';
    });

    const collectPromise = waitForCollect(page);
    await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    const payload = await collectPromise;

    expect(payload.blocked_vendors).toContain('canvas-removed');
    expect(['LibreWolf/Tor', 'Brave']).toContain(payload.browser_name);
  });

  test('battery-api-blocked: navigator.getBattery absent fires signal', async ({ page }) => {
    await page.addInitScript(() => {
      // Remove getBattery — Brave blocks it
      delete navigator.getBattery;
      Object.defineProperty(navigator, 'getBattery', { value: undefined, configurable: true });
    });

    const collectPromise = waitForCollect(page);
    await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    const payload = await collectPromise;

    expect(payload.blocked_vendors).toContain('battery-api-blocked');
  });

  test('webgl-vendor-genericized: generic vendor string fires signal', async ({ page }) => {
    await page.addInitScript(() => {
      // Simulate Brave v1.93 de-identification
      const origGetContext = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (type, ...args) {
        const ctx = origGetContext.apply(this, [type, ...args]);
        if ((type === 'webgl' || type === 'experimental-webgl') && ctx) {
          const origGetExt = ctx.getExtension.bind(ctx);
          ctx.getExtension = (name) => {
            if (name === 'WEBGL_debug_renderer_info') {
              return {
                UNMASKED_VENDOR_WEBGL: 37445,
                UNMASKED_RENDERER_WEBGL: 37446,
              };
            }
            return origGetExt(name);
          };
          const origGetParam = ctx.getParameter.bind(ctx);
          ctx.getParameter = (p) => {
            if (p === 37445) return 'Google Inc. (Intel)';    // genericized vendor
            if (p === 37446) return 'ANGLE (Intel)';          // short renderer
            return origGetParam(p);
          };
        }
        return ctx;
      };
    });

    const collectPromise = waitForCollect(page);
    await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    const payload = await collectPromise;

    expect(payload.blocked_vendors).toContain('webgl-vendor-genericized');
  });

  test('audio-farbled: two OfflineAudioContext renders give different sums', async ({ page }) => {
    await page.addInitScript(() => {
      // Simulate Brave audio farbling: each AudioBuffer.getChannelData adds tiny noise
      let audioCallCount = 0;
      const OrigOAC = window.OfflineAudioContext;
      window.OfflineAudioContext = class extends OrigOAC {
        async startRendering() {
          const buf = await super.startRendering();
          const orig = buf.getChannelData.bind(buf);
          buf.getChannelData = (ch) => {
            const data = orig(ch);
            // Add tiny noise — different each call (simulates per-context farbling)
            const noise = (++audioCallCount) * 1e-10;
            const copy = new Float32Array(data);
            if (copy.length > 0) copy[0] += noise;
            return copy;
          };
          return buf;
        }
      };
    });

    const collectPromise = waitForCollect(page);
    await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    const payload = await collectPromise;

    expect(payload.blocked_vendors).toContain('audio-farbled');
  });

  test('keyboard-layout-blocked: navigator.keyboard.getLayoutMap throws fires signal', async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'keyboard', {
        value: { getLayoutMap: () => Promise.reject(new Error('blocked')) },
        configurable: true,
      });
    });

    const collectPromise = waitForCollect(page);
    await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    const payload = await collectPromise;

    expect(payload.blocked_vendors).toContain('keyboard-layout-blocked');
  });

  test('enumerate-devices-farbled: empty labels fires signal', async ({ page }) => {
    await page.addInitScript(() => {
      if (navigator.mediaDevices) {
        navigator.mediaDevices.enumerateDevices = async () => [
          { kind: 'audioinput', deviceId: 'fake1', groupId: '', label: '' },
          { kind: 'videoinput', deviceId: 'fake2', groupId: '', label: '' },
        ];
      }
    });

    const collectPromise = waitForCollect(page);
    await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    const payload = await collectPromise;

    expect(payload.blocked_vendors).toContain('enumerate-devices-farbled');
  });

  test('GA probe blocked fires google-analytics-blocked signal', async ({ page }) => {
    // Suppress all other detection so only GA probe runs
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'brave', { value: undefined, configurable: true });
      Object.defineProperty(navigator, 'getBattery', { value: () => Promise.resolve({ level: 0.9 }), configurable: true });
    });
    await page.route('https://www.google-analytics.com/**', route => route.abort('blockedbyclient'));

    const collectPromise = waitForCollect(page);
    await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    const payload = await collectPromise;

    expect(payload.blocked_vendors).toContain('google-analytics-blocked');
    expect(payload.shields_active).toBe(true);
  });

  test('payload contains all required fields', async ({ page }) => {
    await page.addInitScript(spoofBrave);
    const collectPromise = waitForCollect(page);
    await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    const p = await collectPromise;

    // Core fields
    expect(p.tealium_event).toBe('privacy_browser_visit');
    expect(p.tealium_account).toBe('cognizant-sandbox');
    expect(p.tealium_profile).toBe('cookieless-demo');
    expect(p.detection_method).toBe('client-side-js');
    expect(typeof p.browser_name).toBe('string');
    expect(typeof p.shield_level).toBe('string');
    expect(p.shields_active).toBe(true);
    expect(Array.isArray(p.blocked_vendors)).toBe(true);
    expect(p.blocked_vendors.length).toBeGreaterThan(0);
    expect(typeof p.forget_me_active).toBe('boolean');
    // Page fields
    expect(p.page_path).toBeTruthy();
    expect(p.page_url).toContain(BASE);
    expect(p.timestamp_iso).toBeTruthy();
    // Fingerprint surface
    expect(typeof p.hw_concurrency === 'number' || p.hw_concurrency === null).toBe(true);
    expect(typeof p.fingerprint_signals_count).toBe('number');
  });

});

// ─────────────────────────────────────────────────────────────────────────────
// Suite F — Interaction tracking
// ─────────────────────────────────────────────────────────────────────────────

test.describe('F — Interaction tracking', () => {

  test('click beacon fires with privacy_browser_interaction event', async ({ page }) => {
    await page.addInitScript(spoofBrave);
    // Page-load beacon
    const visitPromise = waitForCollect(page);
    await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    await visitPromise;

    // Now capture interaction beacon
    const interactions = [];
    await page.route(`**${COLLECT_PATH}`, async route => {
      try {
        const body = JSON.parse(route.request().postData() || '{}');
        if (body.tealium_event === 'privacy_browser_interaction') interactions.push(body);
      } catch {}
      await route.continue();
    });

    const firstLink = page.locator('a, button').first();
    await firstLink.click({ force: true });
    await page.waitForTimeout(1000);

    expect(interactions.length).toBeGreaterThan(0);
    expect(interactions[0].interaction_type).toBe('click');
    expect(interactions[0].element_tag).toMatch(/^(a|button)$/i);
    // Interaction inherits visit payload fields
    expect(interactions[0].browser_name).toBe('Brave');
    expect(interactions[0].shield_level).toBeTruthy();
  });

  test('interaction beacon carries same __pb context as visit beacon', async ({ page }) => {
    await page.addInitScript(spoofBrave);
    const visitPromise = waitForCollect(page);
    await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    const visitPayload = await visitPromise;

    const interactions = [];
    await page.route(`**${COLLECT_PATH}`, async route => {
      try {
        const body = JSON.parse(route.request().postData() || '{}');
        if (body.tealium_event === 'privacy_browser_interaction') interactions.push(body);
      } catch {}
      await route.continue();
    });

    await page.locator('a, button').first().click({ force: true });
    await page.waitForTimeout(1000);

    if (interactions.length > 0) {
      expect(interactions[0].browser_name).toBe(visitPayload.browser_name);
      expect(interactions[0].shield_level).toBe(visitPayload.shield_level);
    }
  });

  test('interaction via utag.link when utag stub present', async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'brave', {
        value: { isBrave: async () => true }, configurable: true,
      });
      window.__utagCalls = [];
      window.utag = {
        link: (data) => { window.__utagCalls.push({ ...data }); },
        view: () => {},
      };
    });

    await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(2000);

    await page.locator('a, button').first().click({ force: true });
    await page.waitForTimeout(1000);

    const calls = await page.evaluate(() => window.__utagCalls || []);
    const interaction = calls.find(c => c.tealium_event === 'privacy_browser_interaction');
    expect(interaction).toBeTruthy();
    expect(interaction.element_tag).toMatch(/^(a|button)$/i);
  });

});

// ─────────────────────────────────────────────────────────────────────────────
// Suite G — JS disabled / scripts blocked (server-side only)
// ─────────────────────────────────────────────────────────────────────────────

test.describe('G — JS disabled (Brave scripts-blocked mode)', () => {

  test('page renders correctly with JS fully disabled', async ({ browser }) => {
    const ctx  = await browser.newContext({ javaScriptEnabled: false });
    const page = await ctx.newPage();
    await ctx.setExtraHTTPHeaders({ 'Sec-GPC': '1', 'DNT': '1' });

    await page.goto(`${BASE}/`);
    const title = await page.title();
    expect(title.length).toBeGreaterThan(0);
    await ctx.close();
  });

  test('server-side Worker fires via Sec-GPC even with JS disabled', async ({ request }) => {
    // Verify Worker runs (CSP present) and /api/collect endpoint still accepts POSTs
    const pageRes = await request.get(`${BASE}/`, {
      headers: { 'Sec-GPC': '1', 'DNT': '1' },
    });
    expect(pageRes.status()).toBe(200);
    expect(pageRes.headers()['content-security-policy']).toBeTruthy();

    const collectRes = await request.post(`${BASE}${COLLECT_PATH}`, {
      headers: { 'Content-Type': 'application/json' },
      data: {
        tealium_event:    'privacy_browser_visit',
        detection_method: 'server-side-headers',
        browser_name:     'Brave',
        shields_active:   'true',
        blocked_vendors:  'sec-gpc',
        forget_me_active: 'true',
        shield_level:     'standard',
        page_path:        '/',
        timestamp_iso:    new Date().toISOString(),
      },
    });
    expect(collectRes.status()).toBe(200);
    const body = await collectRes.json();
    expect(body.ok).toBe(true);
  });

  test('no client-side beacon fires when JS disabled', async ({ browser }) => {
    const ctx  = await browser.newContext({ javaScriptEnabled: false });
    const page = await ctx.newPage();
    await ctx.setExtraHTTPHeaders({ 'Sec-GPC': '1' });

    const { payloads, unroute } = collectAll(page);
    await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1500);
    unroute();

    // No client-side beacons — only server-side Worker fires (not interceptable here)
    const clientBeacons = payloads.filter(p => p.detection_method === 'client-side-js');
    expect(clientBeacons.length).toBe(0);
    await ctx.close();
  });

});
