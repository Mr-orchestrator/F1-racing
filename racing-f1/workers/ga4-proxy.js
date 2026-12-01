/**
 * Racing F1 — First-Party GA4 Gateway (Cloudflare Worker)
 *
 * Obfuscated paths (avoid ad-block filter list matching):
 *   /rf1/assets/loader.js    → GTM container script  (googletagmanager.com/gtm.js)
 *   /rf1/assets/frame.html   → GTM noscript iframe   (googletagmanager.com/ns.html)
 *   /rf1/assets/metrics.js   → gtag.js script        (googletagmanager.com/gtag/js)
 *   /rf1/assets/beacon       → GA4 collect hits      (google-analytics.com/g/collect)
 *
 * Deploy:
 *   wrangler deploy workers/ga4-proxy.js --name ga4-proxy
 *   Route in Cloudflare: f1racing.win/rf1/assets/*  → ga4-proxy
 */

const GA_COLLECT_URL  = 'https://www.google-analytics.com/g/collect';
const GA_SCRIPT_URL   = 'https://www.googletagmanager.com/gtag/js';
const GTM_SCRIPT_URL  = 'https://www.googletagmanager.com/gtm.js';
const GTM_NS_URL      = 'https://www.googletagmanager.com/ns.html';

export default {
  async fetch(request) {
    const url = new URL(request.url);

    // ── Route 0a: proxy GTM container script ───────────────────────────────
    if (url.pathname === '/rf1/assets/loader.js') {
      const id = url.searchParams.get('id') || '';
      const l  = url.searchParams.get('l')  || 'dataLayer';
      const upstream = `${GTM_SCRIPT_URL}?id=${id}&l=${l}`;

      const res = await fetch(upstream, {
        headers: { 'User-Agent': request.headers.get('User-Agent') || '' }
      });

      const body = await res.text();

      return new Response(body, {
        status: res.status,
        headers: {
          'Content-Type':  'application/javascript; charset=UTF-8',
          'Cache-Control': 'public, max-age=900',
          'Access-Control-Allow-Origin': '*'
        }
      });
    }

    // ── Route 0b: proxy GTM noscript iframe ────────────────────────────────
    if (url.pathname === '/rf1/assets/frame.html') {
      const id = url.searchParams.get('id') || '';
      const upstream = `${GTM_NS_URL}?id=${id}`;

      const res = await fetch(upstream, {
        headers: { 'User-Agent': request.headers.get('User-Agent') || '' }
      });

      const body = await res.text();

      return new Response(body, {
        status: res.status,
        headers: {
          'Content-Type':  'text/html; charset=UTF-8',
          'Cache-Control': 'public, max-age=900'
        }
      });
    }

    // ── Route 1: proxy gtag.js script ──────────────────────────────────────
    if (url.pathname === '/rf1/assets/metrics.js') {
      const id = url.searchParams.get('id') || '';
      const upstream = `${GA_SCRIPT_URL}?id=${id}&l=dataLayer`;

      const res = await fetch(upstream, {
        headers: { 'User-Agent': request.headers.get('User-Agent') || '' }
      });

      const body = await res.text();

      return new Response(body, {
        status: res.status,
        headers: {
          'Content-Type':  'application/javascript; charset=UTF-8',
          'Cache-Control': 'public, max-age=7200',
          'Access-Control-Allow-Origin': '*'
        }
      });
    }

    // ── Route 2: proxy GA4 collect hits ────────────────────────────────────
    // GA4 appends /g/collect to the transport_url, so handle both paths
    if (url.pathname === '/rf1/assets/beacon' || url.pathname === '/rf1/assets/beacon/g/collect') {
      // Forward all query params from the original request
      const params = new URLSearchParams(url.search);

      // Append real client IP (GA4 uses it for geo) — Cloudflare provides it
      const clientIP = request.headers.get('CF-Connecting-IP') || '';
      if (clientIP) params.set('uip', clientIP);

      // Append User-Agent override
      const ua = request.headers.get('User-Agent') || '';

      const upstream = `${GA_COLLECT_URL}?${params.toString()}`;

      const res = await fetch(upstream, {
        method:  request.method,
        headers: {
          'User-Agent':    ua,
          'Content-Type':  request.headers.get('Content-Type') || 'text/plain',
        },
        body: request.method === 'POST' ? request.body : undefined,
      });

      return new Response(null, {
        status: res.status,
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Cache-Control': 'no-store'
        }
      });
    }

    return new Response('Not found', { status: 404 });
  }
};
