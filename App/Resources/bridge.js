// Dieselbe Schnittstelle window.pokerogueDesktop wie in der Desktop-App, damit der Autopilot
// unveraendert laeuft. In der App liegen die Dateien unter "Auf meinem iPhone > PokeRogue > Autopilot",
// in der Web-App in der Browser-Datenbank (web/app.js setzt dafuer window.__bridgeSend).
(() => {
  "use strict";
  const native = message => window.webkit.messageHandlers.bridge.postMessage(message);
  const send = (op, args = {}) => (window.__bridgeSend ?? native)({ op, ...args });
  const loadFile = name => send("load", { name: String(name) });
  const saveFile = (name, raw) => send("save", { name: String(name), raw: String(raw) });

  // Hier spielt nur ein Fenster. Das eingehende Netz gilt also immer; Zaehler und
  // Run-Ergebnisse werden wie in der Desktop-App (src/autopilot.js, syncNet) fortgeschrieben.
  async function syncNet(raw) {
    const incoming = JSON.parse(raw);
    let stored = null;
    try {
      stored = JSON.parse(await loadFile("netz.json"));
    } catch {}
    const compatible =
      stored && stored.format === incoming.format && JSON.stringify(stored.sizes) === JSON.stringify(incoming.sizes);
    const merged = compatible ? { ...stored, layers: incoming.layers } : { ...incoming, samples: incoming.samples ?? 0 };
    if (compatible) {
      merged.samples = (stored.samples ?? 0) + (incoming.deltaSamples ?? 0);
      merged.agree = ((stored.agree ?? 0) + (incoming.agree ?? 0)) / 2;
      merged.trainedSince = Math.max(stored.trainedSince ?? 0, incoming.trainedSince ?? 0);
      if ((incoming.switches?.length ?? 0) > (stored.switches?.length ?? 0)) {
        merged.mode = incoming.mode;
        merged.switches = incoming.switches;
        if (incoming.mode === "abschauen") merged.netWaves = [];
      }
      merged.ruleWaves = [...(merged.ruleWaves ?? [])];
      merged.netWaves = [...(merged.netWaves ?? [])];
      for (const r of incoming.newRuns ?? []) (r.net ? merged.netWaves : merged.ruleWaves).push(r.wave);
      merged.ruleWaves = merged.ruleWaves.slice(-60);
      merged.netWaves = merged.netWaves.slice(-60);
    }
    merged.syncVersion = (compatible ? (stored.syncVersion ?? 0) : 0) + 1;
    merged.deltaSamples = 0;
    merged.newRuns = [];
    const out = JSON.stringify(merged);
    return (await saveFile("netz.json", out)) ? out : null;
  }

  window.pokerogueDesktop = Object.freeze({
    isDesktop: true,
    isIOS: true,
    // Vor dem Spielstart geprueft, denn das Spiel legt sofort einen leeren Spielstand an.
    hadSave: Object.keys(localStorage).some(k => /^(data|sessionData)/.test(k)),
    log: (level, message) => void send("log", { level: String(level), raw: String(message) }),
    autopilot: Object.freeze({
      loadMemory: () => loadFile("lerndaten.json"),
      saveMemory: raw => saveFile("lerndaten.json", raw),
      loadFile,
      saveFile,
      syncNet,
    }),
  });

  // Die Anzeige des Autopiloten sitzt oben links: neben die Kamera-Aussparung schieben und
  // so schmal machen, dass Spiel und App-Knopf auf dem Handy frei bleiben.
  document.addEventListener("DOMContentLoaded", () => {
    const style = document.createElement("style");
    style.textContent =
      "#pokerogue-autopilot-overlay{top:calc(6px + env(safe-area-inset-top)) !important;" +
      "left:calc(6px + env(safe-area-inset-left)) !important;" +
      "max-width:max(150px, calc(50vw - 60px - env(safe-area-inset-left))) !important;font-size:10px !important}";
    document.head.append(style);
  });
})();
