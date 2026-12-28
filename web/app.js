// Web-App: was in der iOS-App der Swift-Teil macht. Laeuft vor dem Spiel.
// Autopilot laden, Lerndaten und Sicherungen in IndexedDB, App-Menue, Hinweis auf neue Versionen.
(() => {
  "use strict";
  const REMOTE_AUTOPILOT = "https://raw.githubusercontent.com/Bernouillle/pokerogue-desktop/main/autopilot/autopilot.js";
  const ALLOWED = new Set(["lerndaten.json", "netz.json", "netz-puffer.json"]);
  const KEEP_BACKUPS = 10;
  const BACKUP_MS = 10 * 60_000;

  // Rahmen um das Spiel (spiel.html); ohne ihn, etwa in Tests, die Seite selbst
  const host = window.parent !== window && window.parent.__rahmen ? window.parent : window;
  const frame = (host.__rahmen ??= { lock: null, allowed: false, starts: 0 });
  frame.starts++;

  // --- Speicher -------------------------------------------------------------
  const db = new Promise((resolve, reject) => {
    const open = indexedDB.open("pokerogue-ios", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("kv");
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  async function kv(mode, run) {
    const tx = (await db).transaction("kv", mode);
    const request = run(tx.objectStore("kv"));
    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  }
  const load = key => kv("readonly", s => s.get(key));
  const save = (key, value) => kv("readwrite", s => s.put(value, key));

  // Gegenstueck zu Autopilot.swift; genutzt von bridge.js
  window.__bridgeSend = async ({ op, name, raw }) => {
    if (op === "log") return void console.log(raw);
    if (!ALLOWED.has(name)) throw new Error("unbekannte Datei");
    if (op === "load") return (await load(`datei:${name}`)) ?? null;
    try {
      JSON.parse(raw);
      await save(`datei:${name}`, raw);
      return true;
    } catch (err) {
      console.warn(`${name} nicht gespeichert`, err);
      return false;
    }
  };

  // --- Spielstand -----------------------------------------------------------
  const isSave = key => /^(data|sessionData)/.test(key);
  const hadSave = Object.keys(localStorage).some(isSave);

  function snapshot(reason) {
    const entries = Object.fromEntries(Object.keys(localStorage).map(k => [k, localStorage.getItem(k)]));
    if (!Object.keys(entries).some(isSave)) return null;
    // Gleiches Format wie Desktop- und iOS-App
    return JSON.stringify({ createdAt: new Date().toISOString(), reason, localStorage: entries });
  }

  let backupQueue = Promise.resolve();
  function backUp(reason) {
    const raw = snapshot(reason);
    if (!raw) return backupQueue;
    backupQueue = backupQueue
      .then(async () => save("sicherungen", [raw, ...((await load("sicherungen")) ?? [])].slice(0, KEEP_BACKUPS)))
      .catch(err => console.warn("Sicherung fehlgeschlagen", err));
    return backupQueue;
  }

  function parseSave(raw) {
    const data = JSON.parse(raw);
    const entries = data?.localStorage ?? data;
    const valid = entries && typeof entries === "object" && Object.values(entries).every(v => typeof v === "string");
    if (!valid || !Object.keys(entries).some(isSave)) throw new Error("Kein Spielstand");
    return entries;
  }

  async function restore(entries) {
    await backUp("before-restore");
    localStorage.clear();
    for (const [k, v] of Object.entries(entries)) localStorage.setItem(k, v);
    location.reload();
  }

  async function exportSave() {
    const raw = snapshot("export");
    if (!raw) return tell("Noch kein Spielstand", "Spiele zuerst einen Kampf, dann gibt es etwas zu sichern.");
    const name = `pokerogue-spielstand-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
    await share(new File([raw], name, { type: "application/json" }));
  }

  /** Teilen-Menue des iPhones oeffnen, sonst herunterladen. */
  async function share(file) {
    if (navigator.canShare?.({ files: [file] })) {
      try {
        return await navigator.share({ files: [file] });
      } catch (err) {
        if (err.name === "AbortError") return;
      }
    }
    const link = document.createElement("a");
    link.href = URL.createObjectURL(file);
    link.download = file.name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
  }

  /** Zustand des Spiels und der letzte vor dem vorigen Neuladen, zum Verschicken bei einem Haenger. */
  async function shareReport() {
    const text = `${window.__bericht()}\n===== Vorheriger Start =====\n${(await previousReport) ?? "keiner"}\n\n===== Letzte Starts =====\n${JSON.stringify(await restarts.catch(String), null, 1)}`;
    await share(new File([text], `pokerogue-bericht-${new Date().toISOString().replace(/[:.]/g, "-")}.txt`, { type: "text/plain" }));
  }
  const previousReport = load("bericht").catch(() => null);
  /** Die letzten Neustarts mit dem, was unmittelbar davor geschah. */
  const restarts = previousReport.then(async previous => {
    const list = (await load("starts")) ?? [];
    const lastLines = (title, count) => (previous?.split(`${title}:\n`)[1]?.split("\n\n")[0] ?? "").trim().split("\n").slice(-count);
    // Wie lange lief es davor, mit welcher Version und wie viel Speicher? Daran ist zu sehen, ob eine Aenderung wirkt
    let before = {};
    try {
      before = JSON.parse(previous.split("\n\nVerlauf")[0]);
    } catch {
      // noch kein Bericht
    }
    list.unshift({
      start: new Date().toISOString(),
      art: frame.starts > 1 ? "nur das Spiel" : "ganze App",
      liefMinuten: Math.round((Date.parse(before.jetzt) - Date.parse(before.gestartet)) / 6_000) / 10,
      version: before.version?.id,
      ton: before.ton,
      speicher: JSON.stringify(before.speicher),
      davor: [...lastLines("Verlauf", 3), ...lastLines("Autopilot", 2)],
    });
    await save("starts", list.slice(0, 15));
    return list.slice(0, 15);
  });
  restarts.catch(() => {});
  const keepReport = () => previousReport.then(() => save("bericht", window.__bericht())).catch(() => {});

  function importSave() {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".json,application/json";
    input.onchange = async () => {
      let entries;
      try {
        entries = parseSave(await input.files[0].text());
      } catch {
        return tell("Kein gültiger Spielstand", "Wähle eine Datei, die du hier oder in der Desktop-App exportiert hast.");
      }
      if (await ask("Aktuellen Spielstand ersetzen?", "Der jetzige Stand wird vorher gesichert.", "Ersetzen")) restore(entries);
    };
    input.click();
  }

  async function restoreNewest() {
    const backups = (await load("sicherungen")) ?? [];
    if (!backups.length) return tell("Keine Sicherung", "Es gibt noch keine Sicherung.");
    const choice = await choose(
      "Welche Sicherung laden?",
      backups.map(raw => new Date(JSON.parse(raw).createdAt).toLocaleString("de-DE", { dateStyle: "medium", timeStyle: "short" })),
    );
    if (choice !== null) restore(parseSave(backups[choice]));
  }

  // --- Autopilot ------------------------------------------------------------
  const versionOf = code => /@version\s+([0-9][0-9A-Za-z.+-]*)/.exec(code ?? "")?.[1] ?? null;
  const newer = (a, b) => a.localeCompare(b, "en", { numeric: true }) > 0;

  async function newestAutopilot() {
    const text = async (url, options) => {
      const response = await fetch(url, options);
      return response.ok ? response.text() : null;
    };
    const remote = await text(REMOTE_AUTOPILOT, { cache: "no-cache", signal: AbortSignal.timeout(8_000) }).catch(() => null);
    if (remote?.includes("window.__autopilot") && versionOf(remote)) await save("autopilot", remote).catch(() => {});
    const candidates = [await load("autopilot").catch(() => null), await text("./app/autopilot.js").catch(() => null)];
    return candidates.filter(versionOf).reduce((best, c) => (!best || newer(versionOf(c), versionOf(best)) ? c : best), null);
  }

  // Automodus: der Schalter oben. Er gilt, bis er ausgeschaltet wird, auch ueber jeden Neustart hinweg.
  // Der Autopilot selbst gibt nach vier Neustarts in 15 Minuten auf; hier wird er dann wieder angeworfen.
  const RESUME_KEY = "pokerogueAutopilotResume"; // damit macht er nach einem Neuladen von selbst weiter
  const RETRY_S = [10, 30, 60, 120, 300]; // Wartezeit vor dem 1., 2., ... Versuch auf derselben Welle
  let autoMode = false;
  let blocked = true; // bis der Autopilot geladen und die Frage nach der Sicherung beantwortet ist
  const autoModeLoaded = (async () => {
    // Bis zu dieser Version wurde nur festgehalten, ob er zuletzt lief
    autoMode = (await load("automodus")) ?? !!(await load("autopilot-laeuft"))?.running;
    showAutoMode();
  })().catch(err => console.warn("Automodus nicht lesbar", err));

  async function setAutoMode(on) {
    autoMode = on;
    showAutoMode();
    const ap = window.__autopilot;
    if (on) await ap?.start();
    else ap?.stop("von Hand");
    keepAwake();
    await save("automodus", on).catch(err => console.warn("Automodus nicht gespeichert", err));
  }

  function showAutoMode() {
    frame.autoMode = autoMode;
    autoButton.textContent = autoMode ? "Auto an" : "Auto aus";
    autoButton.setAttribute("aria-checked", String(autoMode));
  }

  let offFor = 0;
  /** Jede Sekunde: Ist der Automodus an, der Autopilot aber aus, nach kurzer Wartezeit wieder starten. */
  async function watchAutoMode() {
    frame.beat = (frame.beat ?? 0) + 1; // Lebenszeichen fuer den Rahmen
    const ap = window.__autopilot;
    if (!autoMode || blocked || !ap || ap.running || document.visibilityState !== "visible") {
      offFor = 0;
      return;
    }
    const wave = globalThis.__pokerogue?.game?.scene?.getScene("battle")?.currentBattle?.waveIndex ?? 0;
    const last = JSON.parse(sessionStorage.getItem("automodus-versuche") ?? "null");
    const tries = last && last.wave === wave && Date.now() - last.at < 30 * 60_000 ? last.tries : 0;
    if (++offFor < RETRY_S[Math.min(tries, RETRY_S.length - 1)]) return;
    offFor = 0;
    sessionStorage.setItem("automodus-versuche", JSON.stringify({ wave, tries: tries + 1, at: Date.now() }));
    console.warn(`Automodus: Autopilot steht (${ap.stopReason || "ohne Grund"}), ${tries + 1}. Neustart auf Welle ${wave}`);
    if (/haengt/.test(ap.stopReason)) {
      sessionStorage.setItem(RESUME_KEY, "[]");
      await keepReport();
      location.reload();
    } else await ap.start();
  }

  // Bildschirm anlassen, solange der Autopilot spielt. Safari erlaubt das je Seitenaufruf erst nach einer
  // Beruehrung; deshalb wird die Erlaubnis bei der ersten geholt, egal wofuer sie war. Sie gehoert dem Rahmen
  // (spiel.html) und gilt damit weiter, wenn sich nur das Spiel darin neu laedt.
  async function lockScreen() {
    const lock = await host.navigator.wakeLock
      .request("screen")
      .catch(err => void (frame.allowed && console.warn(`Bildschirm bleibt nicht an: ${err.message}`)));
    if (!lock) return;
    frame.allowed = true;
    if (frame.lock && !frame.lock.released) return void lock.release();
    frame.lock = lock;
  }
  let stoppedFor = 0;
  async function keepAwake() {
    if (!host.navigator.wakeLock) return;
    const running = autoMode || !!window.__autopilot?.running;
    if (running && document.visibilityState === "visible" && (!frame.lock || frame.lock.released)) await lockScreen();
    // Erst loslassen, wenn der Autopilot geladen ist und einige Sekunden nicht spielt: nach einem Neuladen startet er gleich
    stoppedFor = running || !window.__autopilot ? 0 : stoppedFor + 1;
    if (stoppedFor > 3 && frame.lock) {
      frame.lock.release();
      frame.lock = null;
    }
    hint.hidden = !running || frame.allowed;
  }
  for (const type of ["touchend", "click", "keydown"]) {
    addEventListener(
      type,
      () => {
        if (host.navigator.wakeLock && !frame.allowed) lockScreen().then(keepAwake);
      },
      { capture: true, passive: true },
    );
  }

  // --- Oberflaeche ----------------------------------------------------------
  const el = (tag, props = {}, ...children) => {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
  };

  const autoButton = el("button", { type: "button", id: "app-auto", role: "switch", title: "Automodus: Autopilot spielt, auch nach jedem Neustart" });
  autoButton.onclick = () => {
    autoButton.blur();
    setAutoMode(!autoMode);
  };

  // Nach einem Neuladen spielt der Autopilot ohne Beruehrung weiter: ohne Ton, und der Bildschirm ginge aus.
  const hint = el("div", { id: "app-hint", hidden: true, textContent: "Einmal tippen, damit der Bildschirm anbleibt und der Ton läuft" });

  /** Dialog mit Knoepfen; liefert den Index des gewaehlten Knopfs oder null. */
  function choose(title, options, { text = "", cancel = "Abbrechen" } = {}) {
    return new Promise(resolve => {
      const dialog = el("dialog", { className: "app-dialog" }, el("h2", { textContent: title }));
      if (text) dialog.append(el("p", { textContent: text }));
      const button = (label, value) => {
        const b = el("button", { type: "button", textContent: label });
        b.onclick = () => dialog.close(value);
        return b;
      };
      dialog.append(...options.map((label, i) => button(label, String(i))));
      if (cancel) dialog.append(Object.assign(button(cancel, ""), { className: "cancel" }));
      dialog.onclose = () => {
        dialog.remove();
        document.activeElement?.blur(); // sonst loest die naechste Taste den Menueknopf aus statt im Spiel zu landen
        resolve(dialog.returnValue === "" ? null : Number(dialog.returnValue));
      };
      shield(dialog);
      document.body.append(dialog);
      dialog.showModal();
    });
  }
  const ask = async (title, text, action) => (await choose(title, [action], { text, cancel: "Später" })) === 0;
  const tell = (title, text) => choose(title, [], { text, cancel: "OK" });

  /** Beruehrungen der App-Knoepfe nicht ans Spiel weitergeben. */
  function shield(node) {
    for (const type of ["touchstart", "touchend", "touchmove", "pointerdown", "pointerup", "mousedown", "mouseup", "keydown", "keyup"]) {
      node.addEventListener(type, event => event.stopPropagation());
    }
  }

  async function openMenu() {
    const ap = window.__autopilot;
    const items = [
      ap && [autoMode ? "Automodus ausschalten" : "Automodus einschalten", () => setAutoMode(!autoMode)],
      ["Spielstand sichern und teilen", exportSave],
      ["Spielstand aus Datei laden", importSave],
      ["Automatische Sicherung laden", restoreNewest],
      ["Neu laden", () => location.reload()],
      ["Fehlerbericht teilen", shareReport],
      ["Version", showVersion],
    ].filter(Boolean);
    const choice = await choose("PokeRogue", items.map(i => i[0]), { cancel: "Schließen" });
    if (choice !== null) await items[choice][1]();
  }

  async function showVersion() {
    const build = await fetch("./version.json", { cache: "no-store" }).then(r => r.json()).catch(() => null);
    await tell(
      "PokeRogue Web-App",
      `Spielversion: ${window.__pokerogueWeb.game}\n` +
        `Neueste Version: ${build?.game ?? "keine Verbindung"}\n` +
        `Autopilot: ${window.__autopilot?.version ?? "nicht geladen"}\n\n` +
        "Inoffizielles Fanprojekt, Quellcode unter AGPL-3.0: github.com/Bernouillle/pokerogue-ios",
    );
  }

  const gameReady = () => !!globalThis.__pokerogue?.game?.scene?.getScene?.("battle")?.ui;

  document.addEventListener("DOMContentLoaded", async () => {
    showLoading();
    const button = el("button", { type: "button", id: "app-menu", ariaLabel: "App-Menü", textContent: "•••" });
    button.onclick = () => openMenu().catch(err => tell("Das hat nicht geklappt", String(err.message ?? err)));
    shield(button);
    shield(autoButton);
    document.body.append(button, autoButton, hint);

    navigator.storage?.persist?.().catch(() => {});
    setInterval(() => backUp("auto"), BACKUP_MS);
    setInterval(keepAwake, 2_000);
    setInterval(keepReport, 5_000);
    setInterval(watchAutoMode, 1_000);

    while (!gameReady()) await new Promise(r => setTimeout(r, 100));
    stopLoading();
    sw?.controller?.postMessage("kampfdaten");
    const code = await newestAutopilot();
    await autoModeLoaded;
    // Ohne Spielstand zuerst nach der Sicherung fragen (unten), sonst gleich weiterspielen
    if (autoMode && hadSave && !sessionStorage.getItem(RESUME_KEY)) sessionStorage.setItem(RESUME_KEY, "[]");
    if (code) document.head.append(el("script", { textContent: code }));
    if (!hadSave) {
      const [newest] = (await load("sicherungen").catch(() => null)) ?? [];
      if (newest && (await ask("Spielstand wiederherstellen?", "Hier ist kein Spielstand mehr da, aber es gibt eine Sicherung.", "Wiederherstellen"))) {
        await restore(parseSave(newest));
      }
    }
    blocked = false;
  });

  // --- Starten und aktuell bleiben --------------------------------------------
  const sw = navigator.serviceWorker;
  const page = window.__pokerogueWeb;

  function askWorker(message, timeoutMs) {
    return new Promise(resolve => {
      const channel = new MessageChannel();
      channel.port1.onmessage = event => resolve(event.data);
      setTimeout(resolve, timeoutMs, null);
      sw.controller.postMessage(message, [channel.port2]);
    });
  }

  /**
   * Laeuft vor dem Spiel (kern.html wartet darauf): Beim ersten Mal alles zum Starten in einem Stueck
   * laden, sonst nach einer neuen Version sehen. Klappt das nicht, startet das Spiel trotzdem.
   */
  async function prepare() {
    if (!sw) return;
    const registration = sw.register("./sw.js", { updateViaCache: "none" });
    if (!sw.controller) {
      const controlled = new Promise(resolve => sw.addEventListener("controllerchange", resolve, { once: true }));
      const failed = registration.then(
        r =>
          new Promise(resolve =>
            (r.installing ?? r.waiting)?.addEventListener("statechange", event => event.target.state === "redundant" && resolve()),
          ),
      );
      await Promise.race([controlled, failed]);
      if (!sw.controller) return;
    }
    registration.catch(err => console.warn("Service Worker", err));
    // Der Rahmen hat sich geaendert: ihn einmal mit neu laden
    if (page.shell && host !== window && frame.version !== page.shell && sessionStorage.getItem("rahmen-neu") !== page.shell) {
      sessionStorage.setItem("rahmen-neu", page.shell);
      host.location.reload();
      await new Promise(() => {});
    }
    if (!navigator.onLine) return;
    const id = await askWorker("aktualisieren", 90_000);
    // Neue Version geladen: Seite einmal damit neu oeffnen
    if (id && id !== page.id && sessionStorage.getItem("app-neu") !== id) {
      sessionStorage.setItem("app-neu", id);
      location.reload();
      await new Promise(() => {});
    }
  }

  let bar = () => {};
  let stopLoading = () => {};
  /** Eigener Ladebildschirm ueber dem des Spiels: ein durchgehender Balken fuer Download und Spielstart. */
  function showLoading() {
    const progress = el("progress", { max: 100, value: 0 });
    const text = el("p", { textContent: "Wird gestartet …" });
    const retry = el("button", { type: "button", textContent: "Neu laden", hidden: true });
    retry.onclick = () => location.reload();
    const screen = el("div", { id: "app-loading" }, el("img", { src: "./logo512.png", alt: "" }), progress, text, retry);
    document.body.append(screen);
    let changed = Date.now();
    bar = (value, label) => {
      if (value === progress.value && label === text.textContent) return;
      changed = Date.now();
      progress.value = value;
      text.textContent = label;
      retry.hidden = true;
    };
    const watch = setInterval(() => {
      const scene = globalThis.__pokerogue?.game?.scene?.getScene?.("loading");
      const loader = scene?.load;
      if (loader?.isLoading?.()) {
        // Phaser stellt nur einmal je Bild neue Anfragen, ab Werk hoechstens 32 zugleich. Hier kommt fast
        // alles aus dem Zwischenspeicher, also duerfen es mehr sein. Der verdeckte Ladebildschirm des
        // Spiels (mit Video) wird nicht gezeichnet.
        if (sw?.controller) loader.maxParallelDownloads = 256;
        scene.sys.setVisible(false);
        bar(50 + loader.progress * 50, "Spiel wird vorbereitet …");
      }
      if (Date.now() - changed > 20_000) {
        text.textContent = navigator.onLine ? "Das dauert länger als sonst." : "Keine Internetverbindung.";
        retry.hidden = false;
      }
      // Im Automodus sieht niemand den Knopf
      if (autoMode && Date.now() - changed > 90_000) location.reload();
    }, 20);
    stopLoading = () => {
      clearInterval(watch);
      screen.remove();
    };
  }

  let offered = false;
  sw?.addEventListener("message", async event => {
    if (event.data?.type === "fortschritt" && !gameReady()) bar(event.data.percent / 2, `Spiel wird geladen: ${event.data.percent} %`);
    // Beim Oeffnen kommt die neue Version von selbst. Hier: sie erschien, waehrend die App offen war.
    if (event.data?.type !== "neue-version" || event.data.id === page.id || offered || autoMode || !gameReady()) return;
    offered = true;
    if (await ask("Neue Spielversion geladen", "Zum Verwenden wird das Spiel neu geladen. Der laufende Kampf beginnt dabei von vorn.", "Jetzt verwenden")) {
      await backUp("before-update");
      location.reload();
    }
  });
  sw?.startMessages();

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") return void backUp("background");
    keepAwake();
    if (gameReady()) sw?.controller?.postMessage("aktualisieren");
  });

  page.ready = prepare().catch(err => console.warn("Start ohne Zwischenspeicher", err));
})();
