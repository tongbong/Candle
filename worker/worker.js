/**
 * Relays Yahoo Finance's search and chart routes to the browser build, which Yahoo would refuse:
 * it sends no CORS headers and wants a browser-like user agent. Only these two routes are relayed,
 * so the worker cannot be used as an open proxy, and answers are cached for an hour.
 */
const ALLOWED_ORIGINS = ['https://tongbong.github.io'];
/** A build served on this machine, on any port, for testing. */
const LOCAL_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;
const ALLOWED_PATHS = [/^\/v8\/finance\/chart\/[^/]+$/, /^\/v1\/finance\/search$/];
const YAHOO = 'https://query1.finance.yahoo.com';

export default {
  async fetch(request, env, ctx) {
    const origin = request.headers.get('Origin') ?? '';
    const cors = {
      // Browsers compare this with the page's origin exactly: no trailing slash.
      'Access-Control-Allow-Origin': ALLOWED_ORIGINS.includes(origin) || LOCAL_ORIGIN.test(origin) ? origin : ALLOWED_ORIGINS[0],
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Vary': 'Origin',
    };
    if (request.method === 'OPTIONS') return new Response(null, { headers: cors });
    if (request.method !== 'GET') return new Response('Method not allowed', { status: 405, headers: cors });

    const url = new URL(request.url);
    if (!ALLOWED_PATHS.some(re => re.test(url.pathname)))
      return new Response('Not found', { status: 404, headers: cors });

    const target = YAHOO + url.pathname + url.search;

    // Identical requests are answered from Cloudflare's cache rather than asking Yahoo again.
    const cache = caches.default;
    const cacheKey = new Request(target);
    let response = await cache.match(cacheKey);
    if (!response) {
      const upstream = await fetch(target, {
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) CandleWorkbench/0.1' },
      });
      response = new Response(upstream.body, upstream);
      if (upstream.ok) {
        response.headers.set('Cache-Control', 'public, max-age=3600');
        ctx.waitUntil(cache.put(cacheKey, response.clone()));
      }
    }

    const out = new Response(response.body, response);
    for (const [name, value] of Object.entries(cors)) out.headers.set(name, value);
    return out;
  },
};
