// Misst, wie der Speicher waechst, waehrend der Autopilot spielt.
//   node scripts/speicher-test.mjs [webkit|chromium] [Sekunden] [ohneMusik] [ohneTon] [ohneZeichnen]
// ohneTon: gesperrter Ton wie in Safari nach einem Neustart ohne Beruehrung.
// zerlegen: am Anfang und Ende auf dem Mac zeigen, woraus der Speicher der Seite besteht.
// ohneTextAufschub, ohneTexturen, ohneKlaenge: je einen Verdaechtigen ausschalten.
// abbau: im Titelbild nacheinander Texte, Toene, Bilder und Grafik wegnehmen, was wird frei?
// neuladen: das Spiel mehrmals neu laden, bleibt altes liegen?
// ohneFreigabe: zum Vergleich ohne web/aufraeumen.js.
// aufraeumen: jede Minute zeigen, was nach einer Speicherbereinigung uebrig bleibt.
// klaengeBleiben: zum Vergleich ohne das Aufraeumen in web/ton.js.
// Ausgabe je 10 s: Welle, Speicher der Browserprozesse, dekodierte Toene, Texturen, Zeichenflaechen.
import { execSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { join } from "node:path";

const { webkit, chromium, devices } = createRequire(import.meta.url)("playwright");
const [engine = "webkit", seconds = "150", ...options] = process.argv.slice(2);
const noDraw = options.includes("ohneZeichnen");
const TYPES = { html: "text/html", js: "text/javascript", css: "text/css", json: "application/json", png: "image/png" };
const PREFIX = "/pokerogue-ios/";
const server = createServer((request, response) => {
  const name = decodeURIComponent(new URL(request.url, "http://x").pathname).slice(PREFIX.length) || "index.html";
  const file = join("site", name);
  if (!existsSync(file) || !statSync(file).isFile()) return response.writeHead(404).end();
  response.writeHead(200, { "Content-Type": TYPES[name.split(".").pop()] ?? "application/octet-stream" });
  if (name === "app/aufraeumen.js" && options.includes("ohneFreigabe")) return response.end("");
  if (name === "app/text-upload.js" && options.includes("ohneTextAufschub")) return response.end("");
  const keep = name === "app/ton.js" && options.includes("klaengeBleiben");
  response.end(keep ? readFileSync(file, "utf8").replace("s.hasEnded = true;", "") : readFileSync(file));
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const browser =
  engine === "webkit" ? await webkit.launch({ env: { ...process.env, ...(options.includes("zerlegen") && { Malloc: "1", __XPC_Malloc: "1" }) } }) : await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const { defaultBrowserType, ...phone } = devices["iPhone 15 landscape"];
const context = await browser.newContext({ ...phone, locale: "de-DE" });

await context.addInitScript(({ noDraw, noTextures, noSounds }) => {
  const m = (window.__mem = { decodiert: 0, toene: 0, texturen: 0, texBytes: 0, texNeu: 0, puffer: 0, fbo: 0, canvas: 0, canvasBytes: 0, bilder: 0, blobs: 0, quellen: 0 });
  const decode = BaseAudioContext.prototype.decodeAudioData;
  BaseAudioContext.prototype.decodeAudioData = function (data, ok, bad) {
    const count = buffer => ((m.decodiert += buffer.length * buffer.numberOfChannels * 4), m.toene++, ok?.(buffer), buffer);
    return decode.call(this, data, count, bad);
  };
  if (noSounds) {
    BaseAudioContext.prototype.decodeAudioData = function (data, ok) {
      const empty = this.createBuffer(1, 441, 44100);
      ok?.(empty);
      return Promise.resolve(empty);
    };
    AudioBufferSourceNode.prototype.start = function () {};
  }
  const size = new WeakMap();
  const getContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
    const gl = getContext.call(this, type, ...rest);
    if (!gl || !/webgl/.test(type) || gl.__mem) return gl;
    gl.__mem = true;
    const wrap = (name, after) => {
      const original = gl[name];
      if (original) gl[name] = function (...args) { const r = original.apply(gl, args); after(r, args); return r; };
    };
    let bound = null;
    wrap("createTexture", () => (m.texturen++, m.texNeu++));
    wrap("deleteTexture", (_, [t]) => t && (m.texturen--, (m.texBytes -= size.get(t) ?? 0), size.delete(t)));
    wrap("bindTexture", (_, [, t]) => (bound = t));
    wrap("texImage2D", (_, a) => {
      if (!bound) return;
      const [w, h] = a.length > 6 ? [a[3], a[4]] : [a[5]?.width ?? 0, a[5]?.height ?? 0];
      m.texBytes += w * h * 4 - (size.get(bound) ?? 0);
      size.set(bound, w * h * 4);
    });
    wrap("createBuffer", () => m.puffer++);
    wrap("deleteBuffer", () => m.puffer--);
    wrap("createFramebuffer", () => m.fbo++);
    wrap("deleteFramebuffer", () => m.fbo--);
    if (noTextures) for (const n of ["texImage2D", "texSubImage2D"]) gl[n] = () => {};
    if (noDraw) for (const n of ["drawArrays", "drawElements", "drawArraysInstanced", "drawElementsInstanced"]) gl[n] = () => {};
    return gl;
  };
  const create = Document.prototype.createElement;
  Document.prototype.createElement = function (tag, ...rest) {
    if (/^canvas$/i.test(tag)) m.canvas++;
    return create.call(this, tag, ...rest);
  };
  const OriginalImage = window.Image;
  window.Image = class extends OriginalImage { constructor(...a) { super(...a); m.bilder++; } };
  const { createObjectURL, revokeObjectURL } = URL;
  URL.createObjectURL = b => (m.blobs++, createObjectURL.call(URL, b));
  URL.revokeObjectURL = u => (m.blobs--, revokeObjectURL.call(URL, u));
}, { noDraw, noTextures: options.includes("ohneTexturen"), noSounds: options.includes("ohneKlaenge") });

const page = await context.newPage();
page.on("crash", () => console.log("ABSTURZ"));
/** Speicher aller Browserprozesse in MB, nach Art. */
function processes() {
  const sums = {};
  for (const line of execSync("ps -axo rss=,command=", { maxBuffer: 1e8 }).toString().split("\n")) {
    const [, rss, command] = line.match(/^\s*(\d+)\s+(.*)$/) ?? [];
    const kind = /WebContent|WebKitWebProcess|WPEWebProcess|type=renderer/.test(command) ? "seite" : /WebKit.GPU|type=gpu-process/.test(command) ? "gpu" : null;
    if (kind) sums[kind] = (sums[kind] ?? 0) + Math.round(rss / 1024);
  }
  // Linux: eigener Speicher und geteilter (Bilder) getrennt
  if (process.platform === "linux" && engine === "webkit") {
    for (const line of execSync("ps -axo pid=,command=").toString().split("\n")) {
      if (!/WebKitWebProcess|WPEWebProcess/.test(line)) continue;
      const smaps = readFileSync(`/proc/${line.trim().split(/\s+/)[0]}/smaps_rollup`, "utf8");
      for (const [, name, kb] of smaps.matchAll(/^Pss_(Anon|File|Shmem):\s+(\d+)/gm)) sums[name] = (sums[name] ?? 0) + Math.round(kb / 1024);
    }
  }
  return sums;
}
/** Nach Speicherarten (footprint) und die haeufigsten Objekte (heap). */
function dissect() {
  for (const line of execSync("ps -axo pid=,rss=,command=", { maxBuffer: 1e8 }).toString().split("\n")) {
    if (!/WebKit\.WebContent/.test(line)) continue;
    const pid = line.trim().split(/\s+/)[0];
    for (const command of [`footprint ${pid} | head -60`, `heap -s ${pid} | head -90`]) {
      try {
        console.log(`--- ${command}\n${execSync(`sudo ${command}`, { maxBuffer: 1e8, timeout: 90_000 })}`);
      } catch (error) {
        console.log(`--- ${command}: ${error.message.slice(0, 300)}`);
      }
    }
  }
}
await page.goto(`http://localhost:${server.address().port}${PREFIX}kern.html`);
await page.waitForFunction(() => window.__autopilot?.version && !document.querySelector("#app-loading"), null, { timeout: 120_000 });
await page.waitForTimeout(1_500);
await page.touchscreen.tap(400, 150);
if (options.includes("ohneMusik")) {
  await page.evaluate(() => {
    __pokerogue.game.scene.getScene("battle").loadBgm = async key => {
      throw new Error(`Musik aus: ${key}`);
    };
  });
}
const report = label => console.log(label.padEnd(34), JSON.stringify(processes()));
if (options.includes("abbau") || options.includes("neuladen")) {
  const step = async (label, change) => {
    await page.evaluate(change);
    await page.waitForTimeout(8_000);
    report(label);
  };
  await step("Titelbild", () => {});
  if (options.includes("zerlegen")) dissect();
  if (options.includes("abbau")) {
    const collect = async label => {
      await page.requestGC();
      await page.waitForTimeout(5_000);
      report(label);
    };
    await collect("aufgeraeumt");
    await step("5 s Pause", () => {
      const { loop } = __pokerogue.game;
      loop.sleep();
      setTimeout(() => loop.wake(), 5_000);
    });
    await step("Spiel steht", () => __pokerogue.game.loop.sleep());
    await collect("Spiel steht, aufgeraeumt");
    await step("Ton angehalten", () => __pokerogue.game.sound.context.suspend());
    await step("ohne Toene", () => {
      const { audio } = __pokerogue.game.cache;
      for (const key of audio.getKeys()) audio.remove(key);
    });
    await step("Ton geschlossen", () => __pokerogue.game.sound.context.close());
    await step("ohne Text-Zeichenflaechen", () => {
      for (const t of Object.values(__pokerogue.game.textures.list)) for (const s of t.source) if (s.image instanceof HTMLCanvasElement) s.image.width = s.image.height = 0;
    });
    await step("ohne Bilder", () => {
      __pokerogue.game.loop.stop();
      for (const t of Object.values(__pokerogue.game.textures.list)) for (const s of t.source) if (s.image instanceof HTMLImageElement) ((s.image.src = "data:,"), (s.image = null));
    });
    await step("ohne WebGL", () => __pokerogue.game.renderer.gl.getExtension("WEBGL_lose_context").loseContext());
  } else {
    for (let i = 1; i <= 4; i++) {
      await page.reload();
      await page.waitForFunction(() => window.__autopilot?.version && !document.querySelector("#app-loading"), null, { timeout: 120_000 });
      report(`${i}. Neuladen, sofort`);
      await page.waitForTimeout(10_000);
      report(`${i}. Neuladen, 10 s spaeter`);
    }
  }
  await page.goto("about:blank");
  for (const s of [2, 10]) {
    await page.waitForTimeout(s * 1_000);
    report(`leere Seite, ${s} s`);
  }
  await browser.close();
  process.exit();
}
if (options.includes("ohneTon")) {
  await page.evaluate(() => {
    const { context } = __pokerogue.game.sound;
    context.resume = () => Promise.resolve();
    return context.suspend();
  });
}
await page.click("#app-auto");
for (let t = 0; t <= Number(seconds); t += 10) {
  const state = await page.evaluate(() => {
    const { game } = globalThis.__pokerogue ?? {};
    const scene = game?.scene?.getScene("battle");
    const mb = n => Math.round(n / 1e6);
    const { decodiert, texBytes, ...rest } = window.__mem;
    const verwaist = game.cache.audio.getKeys().filter(k => (game.cache.audio.get(k)?.duration ?? 0) > 15 && !game.sound.sounds.some(s => s.key === k)).length;
    const audio = [...new Set([...game.cache.audio.getKeys().map(k => game.cache.audio.get(k)), ...game.sound.sounds.map(s => s.audioBuffer)])].reduce((s, b) => s + (b?.length ?? 0) * (b?.numberOfChannels ?? 0) * 4, 0);
    return { welle: scene?.currentBattle?.waveIndex, runde: scene?.currentBattle?.turn, phase: scene?.phaseManager?.getCurrentPhase?.()?.phaseName, autopilot: window.__autopilot?.log?.at(-1)?.slice(0, 90), decodiertMB: mb(decodiert), tonSpeicherMB: mb(audio), texMB: mb(texBytes), ...rest, sounds: game.sound.sounds.length, verwaist, liste: Object.keys(game.textures.list).length, objekte: scene.children.list.length, heapMB: mb(performance.memory?.usedJSHeapSize ?? 0) };
  }).catch(error => ({ fehler: error.message.slice(0, 80) }));
  console.log(String(t).padStart(4), JSON.stringify(processes()), JSON.stringify(state));
  if (options.includes("aufraeumen") && t % 60 === 0) {
    await page.requestGC();
    await page.waitForTimeout(3_000);
    console.log("aufgeraeumt", JSON.stringify(processes()));
  }
  if (options.includes("zerlegen") && (t === 60 || t === Number(seconds))) dissect();
  await page.waitForTimeout(10_000);
}
await browser.close();
server.closeAllConnections();
server.close();
