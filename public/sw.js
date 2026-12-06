/* Distribuili offline shell (v11).
 * Strategy: cache-first for Next static assets + uploads + fonts;
 * network-first for page documents (navigations AND explicit prefetches)
 * with cache fallback. Only clean, same-document HTML responses are stored
 * (never errors, redirects like the login redirect, or non-HTML) so a
 * poisoned entry can never serve a login form as a sale page offline.
 * Every branch below is wrapped so the worker ALWAYS answers with a
 * Response — the phone must never see the browser's dead error page.
 * The livreur journée loop pre-fetches its pages (exact URLs, query
 * included) while online so the whole flow keeps working fully offline.
 * Queued sales live in the outbox.
 * v10: purge the v9 page cache (a stale deploy cached HTML referencing a
 * rotated JS chunk → ChunkLoadError "This page couldn't load").
 * v11: purge EVERYTHING (a pre-v11 worker cached the HTML offline page
 * under chunk URLs on flaky networks — every later load SyntaxError'd and
 * the error-card reload looped forever). Plus a content-type guard below
 * so a mismatched body can never poison the static cache again.
 * v12: tunnel-down navigations (phone online, shop PC off) RESOLVE with
 * Cloudflare's 530 / Error 1033 page instead of rejecting — serve the
 * cache fallback for any 5xx document, or the driver sticks on the
 * Cloudflare error with a warm cache sitting unused. */
const VERSION = "dili-sw-v12";
const STATIC_CACHE = `${VERSION}-static`;
const PAGE_CACHE = `${VERSION}-pages`;
// One dashboard and login page per locale, outside the rolling page cache.
const RECOVERY_CACHE = "dili-offline-entry-v1";
const DASHBOARD = /^\/(ar|fr|en)\/livreur\/(\d{4})-(\d{1,2})-(\d{1,2})\/dashboard$/;
const LOGIN = /^\/(ar|fr|en)\/login$/;

function recoveryKey(url) {
  const dash = DASHBOARD.exec(url.pathname);
  if (dash) return new URL(`/${dash[1]}/livreur/offline-entry`, location.origin).href;
  if (LOGIN.test(url.pathname)) return new URL(url.pathname, location.origin).href;
  return null;
}

function dashboardDate(path) {
  const m = DASHBOARD.exec(path);
  return m ? Number(m[2]) * 10000 + Number(m[3]) * 100 + Number(m[4]) : 0;
}

self.addEventListener("install", (event) => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      // Only our own versioned shell caches are purged — the photo cache
      // (dili-img-v1) and any other store survive SW bumps.
      Promise.all(keys.filter((k) => k.startsWith("dili-sw-") && !k.startsWith(VERSION)).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

function isCacheablePage(res) {
  if (!res || !res.ok || res.redirected) return false;
  try {
    return (res.headers.get("content-type") || "").includes("text/html");
  } catch {
    return false;
  }
}

// Keep the newest copy of every driver screen and a bounded history. Compare
// numerical dates so November 10 comes after November 9.
async function trimPages() {
  const cache = await caches.open(PAGE_CACHE);
  const keys = await cache.keys();
  const dated = keys.map((request) => ({ request, url: new URL(request.url) }))
    .filter(({ url }) => DAYPAGE.test(url.pathname))
    .sort((a, b) => dayNum(b.url.pathname) - dayNum(a.url.pathname));
  const screens = new Set();
  const history = dated.filter(({ url }) => {
    const m = DAYPAGE.exec(url.pathname);
    const identity = [m[1], m[5] || "", url.search === "?ready=1" ? url.search : ""].join("/");
    if (screens.has(identity)) return true;
    screens.add(identity);
    return false;
  });
  await Promise.allSettled(history.slice(120).map(({ request }) => cache.delete(request)));
}

async function putPage(req, res) {
  if (!isCacheablePage(res)) return;
  const url = new URL(req.url);
  url.hash = "";
  if (/^\/(?:ar|fr|en)?\/?$/.test(url.pathname)) return;
  const key = url.href;
  const entry = url.search ? null : recoveryKey(url);
  const recoveryCopy = entry ? res.clone() : null;
  const writes = [caches.open(PAGE_CACHE).then(async (cache) => {
    await cache.put(key, res);
    if (DAYPAGE.test(url.pathname)) await trimPages();
  })];
  if (recoveryCopy) {
    writes.push(caches.open(RECOVERY_CACHE).then((cache) => cache.put(entry, recoveryCopy)));
  }
  await Promise.allSettled(writes);
}

async function newestCachedDashboard() {
  const keys = await (await caches.open(PAGE_CACHE)).keys();
  const urls = keys.map((key) => new URL(key.url))
    .filter((url) => url.origin === location.origin && !url.search && dashboardDate(url.pathname))
    .sort((a, b) => dashboardDate(b.pathname) - dashboardDate(a.pathname));
  for (const url of urls) {
    const hit = await cachedDocument(url.href);
    if (hit) return hit;
  }
  return null;
}

const DAYPAGE = /^\/(ar|fr|en)\/livreur\/(\d{4})-(\d{1,2})-(\d{1,2})(\/.*)?$/;
const DAYSLUG = /\/livreur\/(\d{4}-\d{1,2}-\d{1,2})(?:\/|$)/;

/// Serve a cached journée page of ANOTHER day as the requested day: the
/// phone synced on day N, opens offline on day N+k, and still lands directly
/// in the app (no error, no redirect to an old date). The day slug inside the
/// HTML (URL props + flight payload) is rewritten to the requested one and a
/// marker tells the client the server-side day figures (totals, tour) are
/// stale so it resets them. Never cached — it is a view of the old copy.
async function shiftToDay(hit, requestedUrl) {
  try {
    const from = DAYSLUG.exec(new URL(hit.url).pathname);
    const to = DAYSLUG.exec(requestedUrl.pathname);
    if (!from || !to) return null;
    if (from[1] === to[1]) return hit;
    const re = new RegExp("(?<![\\d-])" + from[1] + "(?![\\dT-])", "g");
    let html = await hit.clone().text();
    html = html.replace(re, to[1]);
    const marker = `<script>window.__DILI_DAY_SHIFTED=${JSON.stringify(from[1])};</script>`;
    html = html.includes("<head>") ? html.replace("<head>", "<head>" + marker) : marker + html;
    return new Response(html, { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } });
  } catch {
    return null;
  }
}

/// Newest cached copy of the same journée screen (same locale + sub-page),
/// whatever its day. Use the most recent complete copy.
function dayNum(path) {
  const m = DAYPAGE.exec(path);
  return m ? Number(m[2]) * 10000 + Number(m[3]) * 100 + Number(m[4]) : 0;
}

async function newestCachedSibling(locale, suffix, search = "") {
  try {
    const keys = await (await caches.open(PAGE_CACHE)).keys();
    const urls = keys.map((key) => new URL(key.url))
      .filter((u) => {
        if (u.origin !== location.origin || u.search !== search) return false;
        const m = DAYPAGE.exec(u.pathname);
        return !!m && m[1] === locale && (m[5] || "") === suffix;
      })
      .sort((a, b) => dayNum(b.pathname) - dayNum(a.pathname));
    for (const u of urls) {
      const hit = await cachedDocument(u.href);
      if (hit) return hit;
    }
  } catch {
    /* storage unavailable */
  }
  return null;
}

async function openCachedDashboard(hit, requestedUrl) {
  const target = new URL(hit.url);
  if (target.origin !== requestedUrl.origin || !DASHBOARD.test(target.pathname)) return null;
  if (target.pathname === requestedUrl.pathname) return hit;
  // Dashboard recovery retains its own route and is never served as another screen.
  if (DASHBOARD.test(requestedUrl.pathname)) return shiftToDay(hit, requestedUrl);
  return null;
}

async function cachedDocument(request, options) {
  const hit = await caches.match(request, options);
  if (!hit) return null;
  const html = await hit.clone().text();
  const urls = [...html.matchAll(/(?:src|href)=["'](\/_next\/static\/[^"'<>]+?\.(?:js|css)(?:\?[^"'<>]*)?)["']/g)]
    .map((match) => match[1].replaceAll("&amp;", "&"));
  const assets = await Promise.all([...new Set(urls)].map((url) => caches.match(url)));
  return assets.every(Boolean) ? hit : null;
}

async function offlineFallback(req) {
  try {
    const url = new URL(req.url);
    const exact = await cachedDocument(req);
    if (exact && !/^\/(?:ar|fr|en)?\/?$/.test(url.pathname)) return exact;
    const bare = url.origin + url.pathname;
    const dayRoute = DAYPAGE.exec(url.pathname);
    const ready = url.searchParams.get("ready") === "1" && dayRoute?.[5] === "/commandes";
    const withoutQuery = url.search && !ready ? await cachedDocument(bare) : null;
    if (withoutQuery) return withoutQuery;

    if (LOGIN.test(url.pathname)) {
      const login = await cachedDocument(bare, { cacheName: RECOVERY_CACHE });
      if (login) return login;
    }

    // A warmup fetch must never report a different page as a successful hit.
    const root = /^\/(ar|fr|en)?\/?$/.test(url.pathname);
    if (req.mode === "navigate" && (root || /^\/(ar|fr|en)\/livreur(?:\/|$)/.test(url.pathname))) {
      const locale = url.pathname.split("/")[1] || "ar";
      const now = new Date();
      const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Africa/Algiers", year: "numeric", month: "numeric", day: "numeric",
      }).formatToParts(now);
      const field = (type) => Number(parts.find((part) => part.type === type)?.value);
      const day = [field("year"), field("month"), field("day")].join("-");
      if (root || /^\/(ar|fr|en)\/livreur\/?$/.test(url.pathname)) {
        const suffix = root ? "/dashboard" : "/start";
        const target = new URL(`/${locale}/livreur/${day}${suffix}`, location.origin);
        const saved = await cachedDocument(target.href) || await newestCachedSibling(locale, suffix);
        if (saved || root) return Response.redirect(target.href, 302);
      }
      const locales = [locale, ...["ar", "fr", "en"].filter((l) => l !== locale)];
      // Same screen, any earlier day (the phone synced days ago): relabel it.
      const dm = DAYPAGE.exec(url.pathname);
      if (dm) {
        const sibling = await newestCachedSibling(dm[1], dm[5] || "", ready ? "?ready=1" : "")
          ?? (ready ? await newestCachedSibling(dm[1], "/commandes") : null);
        if (!sibling && dm[5]?.startsWith("/client/")) {
          return Response.redirect(new URL(`/${dm[1]}/livreur/${dm[2]}-${dm[3]}-${dm[4]}?offlineClient=${encodeURIComponent(decodeURIComponent(dm[5].slice(8)))}`, location.origin).href, 302);
        }
        if (sibling) {
          // A dashboard copy also refreshes the recovery entry (survives the
          // rolling page cache being trimmed or cleared).
          if ((dm[5] || "") === "/dashboard") {
            const key = recoveryKey(new URL(sibling.url));
            if (key) await caches.open(RECOVERY_CACHE).then((cache) => cache.put(key, sibling.clone())).catch(() => {});
          }
          const shifted = await shiftToDay(sibling, url);
          if (shifted) return shifted;
        }
      }
      for (const l of locales) {
        const hit = await cachedDocument(`/${l}/livreur/${day}/dashboard`);
        if (hit) {
          const response = await openCachedDashboard(hit, url);
          if (response) return response;
        }
      }

      const entry = await cachedDocument(`/${locale}/livreur/offline-entry`, { cacheName: RECOVERY_CACHE });
      if (entry) {
        const response = await openCachedDashboard(entry, url);
        if (response) return response;
      }
      // Existing installs already have dated pages from before the recovery cache.
      const previous = await newestCachedDashboard();
      if (previous) {
        const response = await openCachedDashboard(previous, url);
        if (response) {
          const key = recoveryKey(new URL(previous.url));
          await caches.open(RECOVERY_CACHE).then((cache) => cache.put(key, previous.clone())).catch(() => {});
          return response;
        }
      }
      for (const l of locales.slice(1)) {
        const hit = await cachedDocument(`/${l}/livreur/offline-entry`, { cacheName: RECOVERY_CACHE });
        if (hit) {
          const response = await openCachedDashboard(hit, url);
          if (response) return response;
        }
      }
      const days = await caches.match(`/${locale}/livreur`);
      if (days) return days;
    }
  } catch {
    // Browser storage can be unavailable or cleared.
  }
  return offlinePage();
}

function docResponse(event) {
  const req = event.request;
  try {
    const signal = typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(12000) : undefined;
    return fetch(req, { signal }).then(
      (res) => {
        // Phone online but server/tunnel down: Cloudflare answers the
        // navigation itself (HTTP 530 / Error 1033 page) so fetch
        // RESOLVES — without this check the driver sticks on the
        // Cloudflare error even with a warm cache. Any 5xx means
        // "server can't serve": work from cache instead. 4xx stays
        // served as-is (real app answers: unknown day, login…), and
        // 5xx is never cached (isCacheablePage needs res.ok), so the
        // error page can neither show nor poison the cache.
        let dead = false;
        try {
          dead = Number(res.status) >= 500;
        } catch {
          dead = false;
        }
        if (dead) return offlineFallback(req);
        // Clone SYNCHRONOUSLY here: once this callback returns, the
        // navigation starts consuming the body and any later clone throws
        // "body is already used" (that bug kept the whole page cache empty).
        let copy = null;
        try {
          copy = res.clone();
        } catch {
          copy = null;
        }
        try {
          if (copy) event.waitUntil(putPage(req, copy).catch(() => {}));
        } catch {
          /* serve anyway */
        }
        return res;
      },
      () => offlineFallback(req)
    ).catch(() => offlineFallback(req));
  } catch {
    return Promise.resolve(offlinePage());
  }
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;

  // API + live data: never intercepted (stale prices/stock break everything).
  if (url.pathname.startsWith("/api/")) return;

  if (url.pathname.startsWith("/icons/tickets/") || url.pathname.startsWith("/uploads/tickets/")) {
    event.respondWith(caches.open("dili-ticket-art-v1").then(async cache => {
      const cached = await cache.match(req);
      if (cached) return cached;
      const response = await fetch(req);
      if (response.ok && response.headers.get("content-type")?.startsWith("image/")) await cache.put(req, response.clone());
      return response;
    }));
    return;
  }

  // App shell assets: JS/CSS chunks, uploads, fonts, icons, manifest.
  // Cache-first, but NEVER synthesize the HTML offline page for these: an
  // HTML body served as a .js chunk parses as SyntaxError ("Unexpected
  // token '<'") and poisons the module graph far worse than a clean fetch
  // failure (every dynamic import in the app has a .catch that handles a
  // rejection honestly). Documents keep the offline-page fallback below —
  // assets reject so callers degrade.
  // Content-type guard: only cache a body matching its URL (.js needs
  // javascript, .css needs css). A mismatched body is still SERVED, just
  // never stored — so a fallback page can never poison the cache again.
  if (url.pathname.startsWith("/_next/static") || url.pathname.startsWith("/uploads") || url.pathname.startsWith("/fonts") || url.pathname.startsWith("/icons") || url.pathname === "/manifest.webmanifest" || url.pathname === "/favicon.ico" || url.pathname === "/apple-touch-icon.png") {    try {
      event.respondWith(
        caches.open(STATIC_CACHE).then((cache) =>
          cache.match(req).then((hit) => hit ?? fetch(req).then((res) => {
            try {
              // A missing asset must not discard every saved driver screen.
              // Network-first documents replace old HTML on the next online visit.
              if (res.status === 404) return res;
              const ct = (res.headers.get("content-type") || "").toLowerCase();
              const p = url.pathname.toLowerCase();
              const okType =
                (p.endsWith(".js") && ct.includes("javascript")) ||
                (p.endsWith(".css") && ct.includes("css")) ||
                (!p.endsWith(".js") && !p.endsWith(".css"));
              if (res.ok && okType) cache.put(req, res.clone());
            } catch {
              /* serve anyway, just don't cache */
            }
            return res;
          }))
        ).catch(() => fetch(req))
      );
    } catch {
      /* let the network handle it */
    }
    return;
  }

  if (req.mode === "navigate") {
    try {
      event.respondWith(docResponse(event));
    } catch {
      try {
        event.respondWith(Promise.resolve(offlinePage()));
      } catch {
        /* unreachable */
      }
    }
    return;
  }

  // Explicit prefetch of page documents (the journée loop warms its pages
  // while online). Same network-first + cache behavior as navigations.
  let accept = "";
  try {
    accept = req.headers.get("accept") || "";
  } catch {
    accept = "";
  }
  if (req.method === "GET" && accept.includes("text/html")) {
    try {
      event.respondWith(docResponse(event));
    } catch {
      /* prefetch must never break the page */
    }
  }
});

function offlinePage() {
  return new Response(
    `<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>غير متصل</title></head>` +
    `<body style="font-family:system-ui;display:flex;min-height:100vh;align-items:center;justify-content:center;background:#070708;color:#e2e8f0;margin:0">` +
    `<div style="text-align:center;padding:24px"><div style="font-size:44px">📴</div>` +
    `<h1>لا يوجد اتصال</h1><p>افتح هذه الصفحة مرة واحدة وأنت متصل لتتوفر دون إنترنت.</p>` +
    `<button onclick="location.reload()" style="padding:12px 28px;border:0;border-radius:10px;background:#c9951a;color:#1c1200;font-size:16px;font-weight:800">إعادة المحاولة</button>` +
    `</div></body></html>`,
        { headers: { "Content-Type": "text/html; charset=utf-8" } }
  );
}
