// Voruebergehend: misst in WebKit, was zwischen "Dateien geladen" und Titelbildschirm dauert.
import { existsSync, readFileSync, statSync, mkdirSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { join } from "node:path";
const { webkit, chromium, devices } = createRequire(import.meta.url)("playwright");
const engine = process.argv[2] ?? "webkit";
const TYPES = { html: "text/html", js: "text/javascript", css: "text/css", json: "application/json", png: "image/png", ttf: "font/ttf" };
const server = createServer((q, r) => {
  const name = decodeURIComponent(new URL(q.url, "http://x").pathname).slice(1);
  const file = join("site", name);
  if (!(existsSync(file) && statSync(file).isFile())) return r.writeHead(404).end();
  r.writeHead(200, { "Content-Type": TYPES[name.split(".").pop()] ?? "application/octet-stream", "Cache-Control": "max-age=600" });
  r.end(name === "spiel.html" ? readFileSync(file, "utf8").replace(/<script src="\.\/app\/[^>]*><\/script>/g, "").replace("window.__pokerogueWeb.ready.then(() => fetch(\"./asset-manifest.json\"))", 'fetch("./asset-manifest.json")') : readFileSync(file));
});
await new Promise(k => server.listen(0, k));
mkdirSync("test-results", { recursive: true });
const { defaultBrowserType, ...phone } = devices["iPhone 15 landscape"];
for (const variant of ["ohne", "zeiten", "software", "software+zeiten", "imagedata", "imagedata+zeiten", "ohne"]) {
  const browser = engine === "webkit" ? await webkit.launch() : await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  const context = await browser.newContext({ ...phone, locale: "de-DE" });
  await context.addInitScript(variant => {
    if (variant.startsWith("software") || variant.startsWith("imagedata")) {
      const get = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (type, options) {
        return get.call(this, type, type === "2d" ? { willReadFrequently: true, ...options } : options);
      };
    }
    if (variant.startsWith("imagedata")) {
      for (const W of [WebGLRenderingContext, WebGL2RenderingContext]) {
        const f = W.prototype.texImage2D;
        W.prototype.texImage2D = function (...a) {
          const c = a[5];
          if (a.length === 6 && c instanceof HTMLCanvasElement && c.width && c.height) a[5] = c.getContext("2d").getImageData(0, 0, c.width, c.height);
          return f.apply(this, a);
        };
      }
    }
    const count = {}, time = {};
    if (variant.includes("zeiten")) {
      const wrap = (o, n) => {
        const f = o[n];
        o[n] = function (...a) {
          const s = performance.now();
          try { return f.apply(this, a); } finally {
            if (window.__c0 && !window.__c1) { count[n] = (count[n] ?? 0) + 1; time[n] = (time[n] ?? 0) + performance.now() - s; }
          }
        };
      };
      for (const n of ["measureText", "fillText", "getImageData", "save", "clearRect"]) wrap(CanvasRenderingContext2D.prototype, n);
      for (const W of [WebGLRenderingContext, WebGL2RenderingContext]) for (const n of ["texImage2D", "getProgramParameter", "checkFramebufferStatus", "texParameteri", "getParameter"]) wrap(W.prototype, n);
      wrap(HTMLCanvasElement.prototype, "getContext");
    }
    const timer = setInterval(() => {
      const scenes = globalThis.__pokerogue?.game?.scene;
      const loader = scenes?.getScene("loading")?.load;
      if (loader && !loader.__seen) loader.__seen = loader.on("complete", () => (window.__c0 = performance.now()));
      if (scenes?.getScene("battle")?.ui) {
        window.__c1 = performance.now();
        clearInterval(timer);
        window.__result = { gesamt: Math.round(window.__c1), aufbau: Math.round(window.__c1 - window.__c0), count, time: Object.fromEntries(Object.entries(time).map(([k, v]) => [k, Math.round(v)])) };
      }
    }, 5);
  }, variant);
  const page = await context.newPage();
  await page.goto(`http://localhost:${server.address().port}/spiel.html`, { waitUntil: "commit" });
  await page.waitForFunction(() => window.__result, null, { timeout: 90_000 });
  console.log("DIAG", variant, JSON.stringify(await page.evaluate(() => window.__result)));
  if (variant === "imagedata" || variant === "software") {
    await page.waitForTimeout(3000);
    await page.screenshot({ path: `test-results/diag-${variant}.png` });
  }
  await browser.close();
}
server.close();
