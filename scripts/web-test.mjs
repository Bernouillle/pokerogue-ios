// Testet die gebaute Web-App (site/) in einem echten Browser mit iPhone-Einstellungen:
// erster Start, Schnittstelle, Menue, Sicherung, Update beim Oeffnen, Start ohne Internet.
//   node scripts/web-test.mjs [webkit|chromium] [site]
// Bilder und Messwerte landen in test-results/.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { join } from "node:path";

const { webkit, chromium, devices } = createRequire(import.meta.url)("playwright");
const [engine = "webkit", site = "site"] = process.argv.slice(2);
const PREFIX = "/pokerogue-ios/";
const TYPES = { html: "text/html", js: "text/javascript", css: "text/css", json: "application/json", png: "image/png", ttf: "font/ttf" };
mkdirSync("test-results", { recursive: true });

const replaced = new Map(); // Dateien des Test-Updates
let requests = 0;
const server = createServer((request, response) => {
  const path = decodeURIComponent(new URL(request.url, "http://x").pathname);
  const name = path.slice(PREFIX.length) || "index.html";
  const file = join(site, name);
  requests++;
  if (name === "haenger.png") return; // wird nie beantwortet
  if (!path.startsWith(PREFIX) || name.includes("..") || !(existsSync(file) && statSync(file).isFile())) return response.writeHead(404).end();
  response.writeHead(200, { "Content-Type": TYPES[name.split(".").pop()] ?? "application/octet-stream", "Cache-Control": "max-age=600" });
  response.end(replaced.get(name) ?? readFileSync(file));
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const root = `http://localhost:${server.address().port}${PREFIX}`;

const check = (name, ok, detail = "") => {
  console.log(`${ok ? "ok    " : "FEHLER"} ${name} ${detail}`);
  if (!ok) process.exitCode = 1;
};
const browser =
  engine === "webkit" ? await webkit.launch() : await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const { defaultBrowserType, ...phone } = devices["iPhone 15 landscape"];
const context = await browser.newContext({ ...phone, locale: "de-DE" });
/** Zeitpunkte des Spielstarts mitschreiben: Seite bereit, Spielcode gestartet, Dateien geladen, Titel. */
const watchPhases = () => {
  const phases = (window.__phases = {});
  const mark = name => (phases[name] ??= Math.round(performance.now()));
  window.__pokerogueWeb?.ready?.then(() => mark("vorbereitet"));
  const timer = setInterval(() => {
    window.__pokerogueWeb?.ready?.then(() => mark("vorbereitet"));
    const scenes = globalThis.__pokerogue?.game?.scene;
    if (!scenes) return;
    mark("spielcode");
    const loader = scenes.getScene("loading")?.load;
    if (loader?.totalToLoad > 0) mark("laden");
    if (loader && !window.__files) {
      window.__files = [];
      loader.on("load", file => window.__files.push([Math.round(performance.now()), file.type, file.key]));
      loader.on("complete", () => mark("dateien"));
    }
    if (scenes.isActive("battle")) mark("geladen");
    if (scenes.getScene("battle")?.ui) mark("titel"), clearInterval(timer);
  }, 10);
};
await context.addInitScript(watchPhases);
// Bildschirmsperre wie in Safari (WebKit, WakeLock.cpp): je Seitenaufruf erst nach einer Beruehrung erlaubt
await context.addInitScript(() => {
  let allowed = false;
  // Beruehrungen im Spiel gelten auch fuer den Rahmen. Nicht navigator.userActivation: page.evaluate zaehlt dort mit.
  for (const type of ["touchend", "click"]) addEventListener(type, event => event.isTrusted && (window.top.__touchedAt = Date.now()), true);
  window.__screenLocks = 0;
  const request = async () => {
    allowed ||= Date.now() - (window.top.__touchedAt ?? 0) < 1_000;
    if (!allowed) throw new DOMException("Permission was denied", "NotAllowedError");
    window.__screenLocks++;
    const lock = { released: false, release: async () => lock.released || ((lock.released = true), window.__screenLocks--) };
    return lock;
  };
  Object.defineProperty(navigator, "wakeLock", { value: { request }, configurable: true });
});
const outer = await context.newPage();
/** Das Spiel laeuft im Rahmen (spiel.html). Alles, was die Seite selbst betrifft, geht dorthin. */
const inGame = new Set(["evaluate", "waitForFunction", "waitForSelector", "click", "textContent"]);
async function gameFrame() {
  for (const end = Date.now() + 30_000; Date.now() < end; await new Promise(r => setTimeout(r, 50))) {
    const inside = outer.frame({ name: "spiel" });
    if (inside) return inside;
    if (!outer.url().endsWith("/spiel.html")) return outer.mainFrame();
  }
  throw new Error("Rahmen ohne Spiel");
}
const page = new Proxy(outer, {
  get(target, name) {
    if (inGame.has(name)) return async (...args) => (await gameFrame())[name](...args);
    const value = target[name];
    return typeof value === "function" ? value.bind(target) : value;
  },
});
page.on("pageerror", error => console.log("Seitenfehler:", error.message));
page.on("framenavigated", frame => console.log("       Seite geladen:", new URL(frame.url()).pathname));
page.on("console", message => /\[AP\].*(haengt|Fehler|Keine Aenderung)/i.test(message.text()) && console.log("Autopilot:", message.text()));

async function ready(label) {
  const start = Date.now();
  requests = 0;
  await page.waitForFunction(() => window.__autopilot?.version && !document.querySelector("#app-loading"), null, { timeout: 120_000 });
  console.log(`       ${label}: ${((Date.now() - start) / 1000).toFixed(1)} s, ${requests} Abrufe`, JSON.stringify(await page.evaluate(() => window.__phases)));
  await loadProfile(page, label);
}
/** Wo beim Laden die Zeit bleibt: Verlauf, laengste Pausen, letzte Dateien. */
async function loadProfile(target, label) {
  const files = await target.evaluate(() => window.__files ?? []);
  if (!files.length) return;
  const at = part => files[Math.min(files.length - 1, Math.floor(files.length * part))][0];
  const gaps = files.slice(1).map((f, i) => [f[0] - files[i][0], files[i][2], f[1], f[2]]).sort((a, b) => b[0] - a[0]);
  console.log(`       ${label}: ${files.length} Dateien, fertig nach 10/50/90/100 %: ${[0.1, 0.5, 0.9, 1].map(at).join(" / ")} ms`);
  console.log(`         laengste Pausen: ${JSON.stringify(gaps.slice(0, 6))}`);
  console.log(`         zuletzt: ${JSON.stringify(files.slice(-6))}`);
}
async function pressUntil(wanted) {
  const phase = () => page.evaluate(() => __pokerogue.game.scene.getScene("battle").phaseManager.getCurrentPhase()?.phaseName);
  for (const end = Date.now() + 120_000; (await phase()) !== wanted; await page.waitForTimeout(300)) {
    if (Date.now() > end) throw new Error(`${wanted} nicht erreicht, haengt bei ${await phase()}`);
    await page.keyboard.press("Space", { delay: 60 });
  }
}
async function measureFrames() {
  const frames = await page.evaluate(
    () =>
      new Promise(resolve => {
        const times = [];
        const tick = now => (times.push(now), times.length < 240 ? requestAnimationFrame(tick) : resolve(times));
        requestAnimationFrame(tick);
      }),
  );
  const gaps = frames.slice(1).map((t, i) => t - frames[i]).sort((a, b) => a - b);
  console.log(`       Bildabstand im Kampf: Median ${gaps[120].toFixed(1)} ms, 95 % unter ${gaps[227].toFixed(1)} ms, laengster ${gaps.at(-1).toFixed(0)} ms`);
}
const pageId = () => page.evaluate(() => window.__pokerogueWeb.id);

try {
  await page.goto(root);
  await page.screenshot({ path: "test-results/web-installieren.png" });
  await page.click("a.play", { noWaitAfter: true });
  await page.waitForURL("**/spiel.html", { waitUntil: "commit" });
  await page.waitForSelector("#app-loading progress");
  await page.screenshot({ path: "test-results/web-laden.png" });
  await ready("erster Start");
  await page.waitForTimeout(2_000);
  await page.screenshot({ path: "test-results/web-spiel.png" });
  const firstId = await pageId();
  check("Service Worker aktiv", await page.evaluate(() => !!navigator.serviceWorker.controller));
  check("WebGL-Spiel laeuft", await page.evaluate(() => __pokerogue.game.renderer.type === 2 && __pokerogue.game.scene.isActive("battle")));
  check(
    "Lerndaten speichern und laden",
    await page.evaluate(async () => {
      const { saveFile, loadFile } = pokerogueDesktop.autopilot;
      const refused = await loadFile("anderes.json").then(() => false, () => true);
      return refused && (await saveFile("netz-puffer.json", '{"a":1}')) && (await loadFile("netz-puffer.json")) === '{"a":1}';
    }),
  );
  await page.click("#app-menu");
  await page.waitForSelector("dialog[open]");
  await page.screenshot({ path: "test-results/web-menue.png" });
  check("Menue zeigt den Autopiloten", (await page.textContent("dialog")).includes("Automodus einschalten"));
  await page.click("dialog .cancel");
  // Erst weiter, wenn der Menueknopf den Fokus los ist: sonst oeffnet die naechste Taste das Menue erneut
  await page.waitForFunction(() => !document.querySelector("dialog") && document.activeElement === document.body);

  // Autopilot spielt wirklich und legt dabei einen Spielstand an
  // Einfuehrung selbst durchklicken: auf langsamen Rechnern dauert sie so lange, dass der Autopilot sie fuer haengend haelt
  await pressUntil("TitlePhase");
  await page.click("#app-auto");
  // Der Autopilot laedt die Seite selbst neu, wenn das Spiel haengt, und macht dann weiter: kurz ohne Spiel ist erlaubt
  await page.waitForFunction(() => globalThis.__pokerogue?.game?.scene.getScene("battle")?.currentBattle?.waveIndex >= 1, null, { timeout: 120_000 });
  await page.waitForFunction(() => Object.keys(localStorage).some(k => k.startsWith("sessionData")), null, { timeout: 60_000 });
  // iOS beendet die Seite mitten im Spiel: danach macht der Autopilot von selbst weiter
  await page.waitForTimeout(3_000);
  await page.goto(`${root}spiel.html`);
  await ready("nach Abbruch durch iOS");
  await page.waitForFunction(() => window.__autopilot?.running, null, { timeout: 15_000 }).catch(() => {});
  check("Autopilot macht nach dem Neuladen weiter", await page.evaluate(() => !!window.__autopilot?.running));
  const screen = () => page.evaluate(() => ({ an: window.top.__screenLocks, hinweis: !document.querySelector("#app-hint").hidden }));
  await page.waitForSelector("#app-hint:not([hidden])", { timeout: 20_000 }).catch(() => {});
  const untouched = await screen();
  await page.screenshot({ path: "test-results/web-hinweis.png" });
  await page.touchscreen.tap(300, 200);
  await page.waitForTimeout(3_000);
  const touched = await screen();
  // Das Spiel laedt sich selbst neu, niemand tippt: Der Rahmen haelt den Bildschirm weiter an
  await page.evaluate(() => setTimeout(() => location.reload(), 0));
  await page.waitForTimeout(1_500);
  await ready("Spiel neu geladen");
  await page.waitForFunction(() => window.__autopilot?.running, null, { timeout: 15_000 }).catch(() => {});
  await page.waitForTimeout(6_000);
  const reloaded = { ...(await screen()), autopilot: await page.evaluate(() => window.__autopilot.running) };
  check("Bildschirm bleibt nach Neuladen ohne Beruehrung an", reloaded.an === 1 && !reloaded.hinweis && reloaded.autopilot, JSON.stringify(reloaded));
  // Der Autopilot gibt nach mehreren Haengern auf: Der Automodus laedt neu und startet ihn wieder
  await page.evaluate(() => {
    window.__vorher = true;
    window.__autopilot.stop("Spiel haengt wiederholt (Test)");
  });
  const revived = await page
    .waitForFunction(() => !window.__vorher && window.__autopilot?.running, null, { timeout: 90_000 })
    .then(() => true, () => false);
  await page.screenshot({ path: "test-results/web-automodus.png" });
  check("Automodus startet einen aufgegebenen Autopiloten wieder", revived);
  check("Bildschirm bleibt nach einer Beruehrung an", untouched.hinweis && touched.an === 1 && !touched.hinweis, JSON.stringify({ untouched, touched }));
  await page.waitForFunction(() => globalThis.__pokerogue?.game?.scene.getScene("battle")?.currentBattle?.waveIndex >= 1, null, { timeout: 120_000 });
  // Chromium laeuft auf GitHub ohne Grafikkarte: dort haelt der Autopilot das Spiel sonst fuer haengend und laedt neu
  const softwareGraphics = engine === "chromium";
  if (softwareGraphics) await page.evaluate(() => document.querySelector("#app-auto").click());
  await page.waitForTimeout(3_000);
  // Wird wirklich etwas gezeichnet? Direkt nach dem Zeichnen Bildpunkte lesen, 12 Sekunden lang.
  const drawing = page.evaluate(
    () =>
      new Promise(resolve => {
        const { game } = __pokerogue;
        const { gl } = game.renderer;
        const seen = { bilder: 0, schwarz: 0 };
        const pixel = new Uint8Array(4);
        const look = () => {
          if (seen.bilder++ % 15) return;
          let lit = 0;
          for (let x = 1; x < 10; x++) {
            for (let y = 1; y < 6; y++) {
              gl.readPixels((gl.drawingBufferWidth * x) / 10, (gl.drawingBufferHeight * y) / 6, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
              if (pixel[0] + pixel[1] + pixel[2] > 24) lit++;
            }
          }
          seen.geprueft = (seen.geprueft ?? 0) + 1;
          if (lit < 5) seen.schwarz++;
        };
        game.events.on("postrender", look);
        setTimeout(() => {
          game.events.off("postrender", look);
          resolve({ ...seen, verloren: gl.isContextLost(), fehler: gl.getError() });
        }, 12_000);
      }),
  );
  for (let i = 1; i <= (softwareGraphics ? 1 : 6); i++) {
    await page.screenshot({ path: `test-results/web-autopilot-${i}.png` });
    await page.waitForTimeout(1_500);
  }
  const drawn = await drawing;
  check("Kampf wird gezeichnet", drawn.geprueft >= (softwareGraphics ? 2 : 4) && drawn.schwarz <= drawn.geprueft / 4 && !drawn.verloren && !drawn.fehler, JSON.stringify(drawn));
  if (!softwareGraphics) await measureFrames();
  if (!softwareGraphics) await page.evaluate(() => document.querySelector("#app-auto").click());

  // Eine Datei kommt nie an: Das Spiel muss trotzdem weiterlaufen (web/waechter.js)
  const seconds = await page.evaluate(
    () =>
      new Promise(resolve => {
        const start = performance.now();
        const loader = __pokerogue.game.scene.getScene("battle").load;
        loader.once("complete", () => resolve(Math.round((performance.now() - start) / 1000)));
        setTimeout(resolve, 60_000, null);
        loader.image("haenger", "haenger.png");
        loader.start();
      }),
  );
  check("Fehlende Datei haelt das Spiel nicht auf", seconds !== null, `${seconds} s`);
  check("Fehlerbericht nennt sie", (await page.evaluate(() => window.__bericht())).includes("haenger.png"));

  // Gesperrter Ton (so nach jedem Neuladen ohne Beruehrung): Die Heilung nach Welle 10, 20, ... muss trotzdem
  // enden, und zwar bevor der Autopilot nach rund 10 s neu laedt.
  const healing = await page.evaluate(async () => {
    const { sound, scene } = __pokerogue.game;
    const { phaseManager } = scene.getScene("battle");
    // Der Autopilot spielt bis zur naechsten Zugauswahl
    const autopilot = window.__autopilot;
    await autopilot.start();
    for (let i = 0; i < 3000 && phaseManager.getCurrentPhase().phaseName !== "CommandPhase"; i++) await new Promise(r => setTimeout(r, 20));
    autopilot.stop();
    const resume = sound.context.resume;
    sound.context.resume = () => Promise.resolve();
    await sound.context.suspend();
    phaseManager.unshiftNew("PartyHealPhase", true);
    phaseManager.getCurrentPhase().end();
    for (let i = 0; i < 300 && phaseManager.getCurrentPhase().phaseName !== "PartyHealPhase"; i++) await new Promise(r => setTimeout(r, 50));
    const heal = phaseManager.getCurrentPhase();
    const start = performance.now();
    while (phaseManager.getCurrentPhase() === heal && performance.now() - start < 30_000) await new Promise(r => setTimeout(r, 100));
    sound.context.resume = resume;
    await sound.context.resume();
    return { phase: heal.phaseName, sekunden: Math.round((performance.now() - start) / 100) / 10 };
  });
  // Ohne Ton wird keine Musik geladen, danach nur das zuletzt verlangte Stueck (web/ton.js)
  const music = await page.evaluate(async () => {
    const { sound, scene } = __pokerogue.game;
    const { load, loadBgm } = scene.getScene("battle");
    const wait = ms => new Promise(r => setTimeout(r, ms));
    const asked = [];
    const audio = load.audio;
    load.audio = (key, ...rest) => (asked.push(key), audio.call(load, key, ...rest));
    // Stumm wie im Schnelldurchlauf des Autopiloten
    sound.mute = true;
    loadBgm("bw/heal");
    await wait(500);
    const muted = [...asked];
    const resume = sound.context.resume;
    sound.context.resume = () => Promise.resolve();
    await sound.context.suspend();
    sound.mute = false;
    const last = loadBgm("bw/evolution");
    // Klaenge enden trotzdem, sonst sammeln sie sich an
    const { audio: cached } = scene.getScene("battle").cache;
    sound.play(cached.getKeys().find(key => cached.get(key).duration < 1));
    const [played] = sound.sounds.slice(-1);
    for (let i = 0; i < 40 && sound.sounds.includes(played); i++) await wait(250);
    const ended = !sound.sounds.includes(played);
    const silent = [...asked];
    sound.context.resume = resume;
    await sound.context.resume();
    await Promise.race([last, wait(30_000)]);
    delete load.audio;
    return { ended, muted, silent, asked, einstellung: JSON.parse(localStorage.getItem("settings")).audio.bgmStreaming };
  });
  check("Ohne Ton keine Musik im Speicher", !music.muted.length && !music.silent.length && music.asked.join() === "bw/evolution" && music.einstellung, JSON.stringify(music));
  check("Klaenge enden auch ohne Ton", music.ended);
  check("Fehlerbericht nennt den Speicher", /"bilderMB": [1-9]/.test(await page.evaluate(() => window.__bericht())));
  const starts = await page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const open = indexedDB.open("pokerogue-ios");
        open.onerror = reject;
        open.onsuccess = () => {
          const request = open.result.transaction("kv").objectStore("kv").get("starts");
          request.onsuccess = () => resolve(request.result);
        };
      }),
  );
  check("Letzte Starts nennen Laufzeit und Speicher", starts[0].liefMinuten >= 0 && /bilderMB/.test(starts[0].speicher), JSON.stringify(starts[0]).slice(0, 250));
  await outer.waitForFunction(() => window.__screenLocks === 0, null, { timeout: 30_000 }).catch(() => {});
  check("Ohne Autopilot darf der Bildschirm ausgehen", (await screen()).an === 0);
  check("Heilung endet auch ohne Ton", healing.phase === "PartyHealPhase" && healing.sekunden < 8, JSON.stringify(healing));

  // Sicherung: beim Verlassen der Seite, danach Spielstand weg -> Wiederherstellung wird angeboten
  const save = await page.evaluate(async () => {
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    await new Promise(r => setTimeout(r, 1_000));
    const key = Object.keys(localStorage).find(k => k.startsWith("data_"));
    return { key, value: localStorage.getItem(key) };
  });
  await page.goto(root); // Spiel beenden, damit es nichts nachspeichert
  await page.evaluate(() => localStorage.clear());
  // iOS hat die App kurz nach dem Start beendet: erst Pause, sonst gibt es nach mehreren Abstuerzen auf
  await outer.evaluate(() => localStorage.setItem("letzter-lauf", JSON.stringify({ ab: 0, bis: 20_000, sichtbar: true, schnell: 0 })));
  await outer.goto(`${root}spiel.html`);
  const pausing = await outer.evaluate(() => ({ text: document.querySelector("#pause:not([hidden])")?.textContent, spiel: !!document.querySelector("iframe").getAttribute("src") }));
  await outer.screenshot({ path: "test-results/web-pause.png" });
  await outer.click("#pause");
  check("Pause nach schnellem Absturz", /in \d+ Sekunden/.test(pausing.text) && !pausing.spiel && (await outer.evaluate(() => !!document.querySelector("iframe").src)), JSON.stringify(pausing));
  await page.waitForSelector("dialog[open]", { timeout: 120_000 });
  await page.click("dialog button:not(.cancel)");
  await page.waitForFunction(key => window.pokerogueDesktop?.hadSave && localStorage.getItem(key), save.key, { timeout: 60_000 });
  await ready("mit Zwischenspeicher");
  check("Von Hand gestoppt bleibt gestoppt", !(await page.evaluate(() => window.__autopilot.running)));
  check("Sicherung wiederhergestellt", (await page.evaluate(key => localStorage.getItem(key)?.length, save.key)) > 0);

  // Update: neue Spielseite, neue Kennung
  const next = JSON.parse(readFileSync(join(site, "files.json")));
  const version = JSON.parse(readFileSync(join(site, "version.json")));
  const html = readFileSync(join(site, "kern.html"), "utf8").replace(firstId, "testupdate01");
  next.id = version.id = "testupdate01";
  next.files["kern.html"] = createHash("sha256").update(html).digest("hex").slice(0, 12);
  replaced.set("kern.html", html).set("files.json", JSON.stringify(next)).set("version.json", JSON.stringify(version));
  await page.goto(`${root}spiel.html`);
  await page.waitForFunction(() => window.__pokerogueWeb?.id === "testupdate01", null, { timeout: 60_000 });
  await ready("Start mit Update");
  check("Update beim Oeffnen uebernommen", (await pageId()) === "testupdate01");

  // Zum Vergleich: dieselbe Spielversion ohne unsere Web-App (wie pokerogue.net), zweimal
  const plain = await browser.newContext({ ...phone, locale: "de-DE", serviceWorkers: "block" });
  await plain.addInitScript(watchPhases);
  const original = await plain.newPage();
  replaced.set(
    "index.html",
    html
      .replace(/<script src="\.\/app\/[^>]*><\/script>/g, "")
      .replace('window.__pokerogueWeb.ready.then(() => fetch("./asset-manifest.json"))', 'fetch("./asset-manifest.json")'),
  );
  // Nur Vergleichswerte, ohne Grafikkarte nicht aussagekraeftig
  for (const label of softwareGraphics ? [] : ["Original, erster Start", "Original, zweiter Start"]) {
    requests = 0;
    await original.goto(root, { waitUntil: "commit" });
    await original.waitForFunction(() => window.__phases?.titel, null, { timeout: 120_000 });
    console.log(`       ${label}: ${requests} Abrufe`, JSON.stringify(await original.evaluate(() => window.__phases)));
    await loadProfile(original, label);
  }
  await plain.close();

  // Ohne Internet: Server weg
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  await page.goto(`${root}spiel.html`);
  await ready("Start ohne Internet");
  check("Startet ohne Internet", (await pageId()) === "testupdate01");
} catch (error) {
  check("Ablauf", false, error.message);
  await page.screenshot({ path: "test-results/web-fehler.png" }).catch(() => {});
} finally {
  await browser.close();
  server.close();
}
