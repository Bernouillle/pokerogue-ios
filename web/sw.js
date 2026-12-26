// Service Worker der Web-App. files.json nennt zu jeder Datei eine Pruefsumme. Dateien werden unter
// "<pfad>?v=<pruefsumme>" gespeichert: Was sich nicht aendert, wird nie zweimal geladen, und was schon
// einmal gebraucht wurde, geht auch ohne Internet.

const STATE = "pokerogue-ios-stand";
const FILES = "pokerogue-ios-dateien";
const ROOT = new URL("./", self.location).href;
const CHECK_MS = 4_000;
// Fehlen weniger Dateien, ist einzeln laden kleiner als das ganze Paket.
const PACK_FROM = 100;
const TYPES = {
  html: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  json: "application/json; charset=utf-8",
  webmanifest: "application/manifest+json",
  xml: "application/xml",
  png: "image/png",
  ttf: "font/ttf",
  wav: "audio/wav",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
};

let state = null; // { id, files, packs, old }: old = Dateien der vorigen Version, falls noch eine Seite damit laeuft
let updating = null;

const opened = {};
/** Speicher nur einmal oeffnen: beim Start kommen hunderte Anfragen auf einmal. */
const store = name => (opened[name] ??= caches.open(name));
const keyOf = (path, hash) => `${ROOT}${path.split("/").map(encodeURIComponent).join("/")}?v=${hash}`;

async function broadcast(message) {
  for (const client of await self.clients.matchAll({ includeUncontrolled: true })) client.postMessage(message);
}

async function loadState() {
  if (!state) {
    const saved = await (await store(STATE)).match("stand");
    if (saved) state = await saved.json();
  }
  return state;
}

async function get(path, hash) {
  const cache = await store(FILES);
  const key = keyOf(path, hash);
  const hit = await cache.match(key);
  if (hit) return hit;
  const response = await fetch(key);
  if (response.status === 200) {
    // Voller Speicher darf das Spiel nicht stoeren.
    await cache.put(key, response.clone()).catch(() => {});
  }
  return response;
}

async function newest() {
  const response = await fetch(`${ROOT}version.json?t=${Date.now()}`, { cache: "no-store", signal: AbortSignal.timeout(CHECK_MS) });
  if (!response.ok) throw new Error(`version.json: ${response.status}`);
  return response.json();
}

/** Alle Dateien eines Pakets in den Speicher bringen: am Stueck (ein Abruf statt hunderter) oder nur die fehlenden. */
async function loadPack({ url, size, paths }, files, onProgress = () => {}) {
  const cache = await store(FILES);
  const have = new Set((await cache.keys()).map(request => request.url));
  const missing = paths.filter(([path]) => !have.has(keyOf(path, files[path])));
  if (!missing.length) return;
  if (missing.length < PACK_FROM) {
    let done = 0;
    const queue = missing.map(([path]) => path);
    await Promise.all(
      Array.from({ length: 8 }, async () => {
        for (let path = queue.shift(); path; path = queue.shift()) {
          const response = await get(path, files[path]);
          if (!response.ok) throw new Error(`${path}: ${response.status}`);
          onProgress(++done / missing.length);
        }
      }),
    );
    return;
  }

  const response = await fetch(ROOT + url);
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  let received = 0;
  const counted = response.body.pipeThrough(
    new TransformStream({
      transform(chunk, controller) {
        received += chunk.byteLength;
        onProgress(Math.min(1, received / size));
        controller.enqueue(chunk);
      },
    }),
  );
  const reader = counted.pipeThrough(new DecompressionStream("gzip")).getReader();
  let chunk = new Uint8Array(0);
  async function take(length) {
    const out = new Uint8Array(length);
    let filled = 0;
    while (filled < length) {
      if (!chunk.length) {
        const { value, done } = await reader.read();
        if (done) throw new Error(`${url} ist unvollstaendig`);
        chunk = value;
      }
      const part = chunk.subarray(0, length - filled);
      out.set(part, filled);
      filled += part.length;
      chunk = chunk.subarray(part.length);
    }
    return out;
  }
  let writes = [];
  for (const [path, length] of paths) {
    const body = await take(length);
    const type = TYPES[path.split(".").pop()] ?? "application/octet-stream";
    writes.push(cache.put(keyOf(path, files[path]), new Response(body, { headers: { "Content-Type": type, "Content-Length": String(length) } })));
    if (writes.length >= 32) {
      await Promise.all(writes);
      writes = [];
    }
  }
  await Promise.all(writes);
}

/**
 * Neue Version laden, falls es eine gibt. Umgeschaltet wird erst, wenn alles zum Starten da ist.
 * Die Kampfdaten kommen danach im Hintergrund, damit Kaempfe nicht auf hunderte kleine Dateien warten.
 */
function update() {
  updating ??= (async () => {
    const current = await loadState();
    const { id } = await newest();
    if (current?.id === id) return false;
    const response = await fetch(`${ROOT}files.json?v=${id}`);
    if (!response.ok) throw new Error(`files.json: ${response.status}`);
    const next = await response.json();
    if (next.id !== id) throw new Error("Veroeffentlichung laeuft noch");
    let shown = -1;
    await loadPack(next.packs.start, next.files, fraction => {
      const percent = Math.floor(fraction * 100);
      if (percent !== shown) broadcast({ type: "fortschritt", percent: (shown = percent) });
    });
    next.old = current?.files ?? {};
    await (await store(STATE)).put("stand", new Response(JSON.stringify(next)));
    state = next;
    await prune(next).catch(() => {});
    broadcast({ type: "neue-version", id });
    return true;
  })().finally(() => {
    updating = null;
  });
  return updating;
}

let loadingBattle = null;
function loadBattle() {
  loadingBattle ??= loadState()
    .then(async current => {
      const states = await store(STATE);
      const done = await (await states.match("kampf"))?.text();
      if (!current || done === current.packs.kampf.url) return;
      await loadPack(current.packs.kampf, current.files);
      await states.put("kampf", new Response(current.packs.kampf.url));
    })
    .finally(() => {
      loadingBattle = null;
    });
  return loadingBattle;
}

async function prune({ files, old }) {
  const keep = new Set();
  for (const list of [files, old]) for (const [path, hash] of Object.entries(list)) keep.add(keyOf(path, hash));
  const cache = await store(FILES);
  for (const request of await cache.keys()) if (!keep.has(request.url)) await cache.delete(request);
}

self.addEventListener("install", event => {
  event.waitUntil(update().then(() => self.skipWaiting()));
});
self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));
self.addEventListener("message", event => {
  if (event.data === "aktualisieren") {
    // Antwort: welche Version ab jetzt ausgeliefert wird
    const answer = async () => event.ports[0]?.postMessage((await loadState())?.id ?? null);
    event.waitUntil(update().catch(() => {}).then(answer));
  } else if (event.data === "kampfdaten") {
    event.waitUntil(loadBattle().catch(() => {}));
  }
});

self.addEventListener("fetch", event => {
  const { request } = event;
  // Videos fragt Safari stueckweise an, das beantwortet der Server selbst.
  if (request.method !== "GET" || !request.url.startsWith(ROOT) || request.headers.has("range")) return;
  const path = decodeURIComponent(request.url.slice(ROOT.length).split(/[?#]/)[0]) || "index.html";
  if (/^(version\.json|files\.json|sw\.js|packs\/.*)$/.test(path)) return;
  event.respondWith(
    loadState().then(known => {
      const hash = known?.files[path] ?? known?.old[path];
      return hash ? get(path, hash) : fetch(request);
    }),
  );
});
