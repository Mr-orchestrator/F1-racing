/**
 * Cloudflare Pages Middleware (_middleware.js)
 * Runs on every request — equivalent to Vercel's middleware.js
 *
 * 1. AI Crawler Detection → fire-and-forget POST to /api/bot-collect
 * 2. Per-request CSP nonce injection into all HTML responses
 */

// ── Server-side privacy browser signals (HTTP headers only — no JS needed) ──
//
// This runs even when Brave has ALL shields ON (scripts blocked, Forget Me active,
// aggressive fingerprinting) because HTTP request headers are always visible at the edge.
//
// Brave Shield feature → server-side signal:
//   Script blocking         → Sec-GPC: 1 still sent (Brave sends it at network layer)
//   Forget Me / ephemeral   → no Cookie header on repeat visits
//   Aggressive fingerprinting → no Accept-Language variation, Accept-Encoding normalized
//   Tracker/ad blocking     → (detected client-side when scripts do load)
//
function detectPrivacyBrowser(request) {
  const ua          = request.headers.get('user-agent') || '';
  const secGpc      = request.headers.get('sec-gpc');           // Brave + Firefox: "1"
  const cookie      = request.headers.get('cookie') || '';
  const dnt         = request.headers.get('dnt');               // "1" = Do Not Track
  const acceptLang  = request.headers.get('accept-language') || '';
  const fetchMode   = request.headers.get('sec-fetch-mode') || '';
  const fetchDest   = request.headers.get('sec-fetch-dest') || '';

  const signals = [];
  let browser = 'unknown';
  let forgetMe = false;
  let shieldLevel = 'unknown';

  // ── Brave detection ───────────────────────────────────────────────────────
  // Brave sends Sec-GPC: 1 on EVERY request regardless of JS/shield settings.
  // Chrome UA without Edge/Opera/Chromium suffix = Brave.
  if (secGpc === '1' && /Chrome/i.test(ua) && !/Edg|OPR|Chromium/i.test(ua)) {
    browser = 'Brave';
    signals.push('sec-gpc');

    // Forget Me: Brave with "Forget me when I close" enabled clears all cookies
    // on tab close. First visit after a close has NO cookie — strong signal.
    if (cookie === '') {
      forgetMe = true;
      signals.push('no-cookie-brave-forget-me');
    }

    // Brave normalizes Accept-Language to just the base language (e.g. "en-US")
    // in aggressive fingerprinting mode — no quality values (q=0.9 etc.)
    if (acceptLang && !/;q=/.test(acceptLang)) {
      shieldLevel = 'aggressive';
      signals.push('accept-lang-normalized');
    } else if (cookie === '') {
      shieldLevel = 'standard+forget-me';
    } else {
      shieldLevel = 'standard';
    }
  }

  // ── Firefox Enhanced Tracking Protection (Strict mode) ───────────────────
  if (secGpc === '1' && /Firefox/i.test(ua)) {
    browser = 'Firefox-ETP-Strict';
    signals.push('sec-gpc');
  }

  // ── Tor Browser / LibreWolf ───────────────────────────────────────────────
  // UA is Firefox ESR, no cookie (Tor clears all cookies), Sec-GPC: 1
  if (/Firefox/i.test(ua) && cookie === '' && secGpc === '1') {
    browser = 'Tor/LibreWolf';
    signals.push('sec-gpc', 'no-cookie');
  }

  // ── Safari ITP ────────────────────────────────────────────────────────────
  if (/Safari/i.test(ua) && !/Chrome/i.test(ua) && dnt === '1') {
    browser = 'Safari-ITP';
    signals.push('dnt');
  }

  // ── Generic privacy browser (DNT only) ───────────────────────────────────
  if (signals.length === 0 && dnt === '1') {
    browser = 'privacy-browser';
    signals.push('dnt');
  }

  if (signals.length === 0) return null;

  return {
    browser,
    signals,
    forget_me:       forgetMe,
    shield_level:    shieldLevel,
    scripts_blocked: false, // can't confirm from headers alone — middleware fires regardless
  };
}

const AI_CRAWLERS = [
  { name: 'GPTBot',               re: /\bGPTBot\b/i,               vendor: 'OpenAI',      class: 'crawler' },
  { name: 'OAI-SearchBot',        re: /\bOAI-SearchBot\b/i,        vendor: 'OpenAI',      class: 'crawler' },
  { name: 'ChatGPT-User',         re: /\bChatGPT-User\b/i,         vendor: 'OpenAI',      class: 'agent'   },
  { name: 'ClaudeBot',            re: /\bClaudeBot\b/i,            vendor: 'Anthropic',   class: 'crawler' },
  { name: 'Claude-User',          re: /\bClaude-User\b/i,          vendor: 'Anthropic',   class: 'agent'   },
  { name: 'Claude-SearchBot',     re: /\bClaude-SearchBot\b/i,     vendor: 'Anthropic',   class: 'crawler' },
  { name: 'anthropic-ai',         re: /\banthropic-ai\b/i,         vendor: 'Anthropic',   class: 'crawler' },
  { name: 'PerplexityBot',        re: /\bPerplexityBot\b/i,        vendor: 'Perplexity',  class: 'crawler' },
  { name: 'Perplexity-User',      re: /\bPerplexity-User\b/i,      vendor: 'Perplexity',  class: 'agent'   },
  { name: 'cohere-ai',            re: /\bcohere-ai\b/i,            vendor: 'Cohere',      class: 'crawler' },
  { name: 'Google-Extended',      re: /\bGoogle-Extended\b/i,      vendor: 'Google',      class: 'crawler' },
  { name: 'Gemini-Deep-Research', re: /\bGemini-Deep-Research\b/i, vendor: 'Google',      class: 'agent'   },
  { name: 'Bytespider',           re: /\bBytespider\b/i,           vendor: 'ByteDance',   class: 'crawler' },
  { name: 'Applebot-Extended',    re: /\bApplebot-Extended\b/i,    vendor: 'Apple',       class: 'crawler' },
  { name: 'Meta-ExternalAgent',   re: /\bMeta-ExternalAgent\b/i,   vendor: 'Meta',        class: 'crawler' },
  { name: 'Diffbot',              re: /\bDiffbot\b/i,              vendor: 'Diffbot',     class: 'crawler' },
  { name: 'CCBot',                re: /\bCCBot\b/i,                vendor: 'CommonCrawl', class: 'crawler' },
];

function detectAICrawler(ua) {
  if (!ua) return null;
  for (const bot of AI_CRAWLERS) {
    if (bot.re.test(ua)) return bot;
  }
  return null;
}

export async function onRequest(context) {
  const { request, next, env } = context;
  const url = new URL(request.url);

  // Skip API routes and static assets — let them pass through untouched
  const skip = /^\/(api\/|_headers|favicon|.*\.(css|js|png|jpg|jpeg|svg|ico|woff2?|ttf|gif|webp|json|txt|xml))/.test(url.pathname);
  if (skip) return next();

  // ── 1. AI Crawler Detection ───────────────────────────────────────────────
  const ua = request.headers.get('user-agent') || '';
  const crawler = detectAICrawler(ua);

  if (crawler) {
    const tealiumUrl = (env && env.TEALIUM_COLLECT_URL) ||
      'https://collect-us-west-2.tealiumiq.com/integration/event/cognizant-sandbox/cookieless-demo/rivqkx';

    const payload = JSON.stringify({
      tealium_account:      'cognizant-sandbox',
      tealium_profile:      'f1racing',
      tealium_event:        'ai_crawler_visit',
      crawl_agent_detected: 'true',
      crawl_agent_name:     crawler.name,
      crawl_agent_vendor:   crawler.vendor,
      crawl_agent_class:    crawler.class,
      page_url:             request.url,
      page_path:            url.pathname,
      referrer:             request.headers.get('referer') || '',
      user_agent:           ua,
      ip:                   request.headers.get('cf-connecting-ip') || '',
      timestamp_iso:        new Date().toISOString()
    });

    // Direct to Tealium — no internal hop, halves Cloudflare invocation cost
    context.waitUntil(
      fetch(tealiumUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payload
      }).catch(() => {})
    );
  }

  // ── 2. Server-side Privacy Browser Detection ─────────────────────────────
  const privacyBrowser = detectPrivacyBrowser(request);

  if (privacyBrowser) {
    const tealiumUrl = (env && env.TEALIUM_COLLECT_URL) ||
      'https://collect-us-west-2.tealiumiq.com/integration/event/cognizant-sandbox/cookieless-demo/rivqkx';

    context.waitUntil(
      fetch(tealiumUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tealium_account:   'cognizant-sandbox',
          tealium_profile:   'cookieless-demo',
          tealium_event:     'privacy_browser_visit',
          detection_method:  'server-side-headers',   // fires even with JS/scripts blocked
          browser_name:      privacyBrowser.browser,
          shields_active:    'true',
          shield_level:      privacyBrowser.shield_level,  // standard / aggressive / standard+forget-me
          forget_me_active:  String(privacyBrowser.forget_me),
          blocked_vendors:   privacyBrowser.signals.join(','),
          scripts_blocked:   'unknown',                // server-side can't confirm
          page_url:          request.url,
          page_path:         url.pathname,
          referrer:          request.headers.get('referer') || '',
          user_agent:        ua,
          accept_language:   request.headers.get('accept-language') || '',
          sec_gpc:           request.headers.get('sec-gpc') || '',
          dnt:               request.headers.get('dnt') || '',
          has_cookie:        String(!!request.headers.get('cookie')),
          ip:                request.headers.get('cf-connecting-ip') || '',
          cf_country:        request.cf?.country || '',
          cf_colo:           request.cf?.colo || '',
          timestamp_iso:     new Date().toISOString(),
        })
      }).catch(() => {})
    );
  }

  // ── 4. Nonce Generation ───────────────────────────────────────────────────
  const randomBytes = new Uint8Array(16);
  crypto.getRandomValues(randomBytes);
  const nonce = btoa(String.fromCharCode(...randomBytes));

  // ── 3. Fetch HTML from Cloudflare Pages asset ─────────────────────────────
  const response = await next();

  const contentType = response.headers.get('content-type') || '';
  if (!contentType.includes('text/html')) return response;

  // ── 4. Inject nonce into all <script> tags ────────────────────────────────
  let html = await response.text();
  html = html.replace(/<script([^>]*)>/gi, (match, attrs) => {
    if (/\bnonce\s*=/i.test(attrs)) return match;
    return `<script${attrs} nonce="${nonce}">`;
  });

  // ── 5. Build CSP header ───────────────────────────────────────────────────
  const csp = [
    "default-src 'self'",
    `script-src 'nonce-${nonce}' 'strict-dynamic' 'unsafe-inline'` +
      " https://www.googletagmanager.com" +
      " https://www.google-analytics.com" +
      " https://assets.adobedtm.com" +
      " https://tags.tiqcdn.com" +
      " https://*.tiqcdn.com" +
      " https://cdn.jsdelivr.net",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://cdn.jsdelivr.net",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data: https:",
    "connect-src 'self'" +
      " https://www.google-analytics.com" +
      " https://www.google.com" +
      " https://region1.google-analytics.com" +
      " https://region1.analytics.google.com" +
      " https://www.googletagmanager.com" +
      " https://assets.adobedtm.com" +
      " https://*.adobedc.net" +
      " https://*.demdex.net" +
      " https://*.omtrdc.net" +
      " https://tags.tiqcdn.com" +
      " https://*.tiqcdn.com" +
      " https://collect.tealiumiq.com" +
      " https://*.tealiumiq.com" +
      " https://cdn.jsdelivr.net",
    "object-src 'none'",
    "base-uri 'none'",
    "frame-src https://www.googletagmanager.com https://*.demdex.net",
    "report-uri /api/csp-report"
  ].join('; ');

  const headers = new Headers(response.headers);
  headers.set('Content-Security-Policy', csp);
  headers.set('Content-Type', 'text/html; charset=utf-8');
  headers.set('Cache-Control', 'no-store, no-cache, must-revalidate');
  headers.set('x-csp-nonce', nonce);
  if (crawler) headers.set('x-crawler-detected', `${crawler.name} (${crawler.vendor})`);

  return new Response(html, { status: response.status, statusText: response.statusText, headers });
}
