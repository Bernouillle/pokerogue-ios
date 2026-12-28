// Haelt den Speicher fuer Musik klein. Das Spiel entpackt jedes Musikstueck ganz (16 bis 39 MB), beim
// Autopiloten fast in jeder Welle ein neues, und iOS beendet Seiten, die zu viel Speicher brauchen. Deshalb:
//   - Musik nur stueckweise entpacken: die Einstellung des Spiels dafuer (BGM Streaming) einmal einschalten
//   - solange nichts zu hoeren ist, gar keine Musik laden: Der Autopilot schaltet im Schnelldurchlauf stumm,
//     und nach einem Neustart ohne Beruehrung sperrt Safari den Ton
//   - Klaenge auch bei gesperrtem Ton enden lassen: Dann steht dessen Uhr, kein Ruf und kein Treffer waere je
//     zu Ende, und das Spiel hielte alle fest (rund 3 je Sekunde), bis iOS die App nach einigen Minuten beendet
//   - Musik wegwerfen, die erst fertig wurde, als das Spiel sie schon nicht mehr brauchte
(() => {
  "use strict";
  const DONE = "musik-stueckweise"; // nur einmal, danach gilt, was im Spiel eingestellt ist
  if (!localStorage.getItem(DONE) && typeof AudioDecoder !== "undefined") {
    try {
      const settings = JSON.parse(localStorage.getItem("settings") ?? "{}");
      settings.audio = { ...settings.audio, bgmStreaming: true };
      settings.meta ??= { gameVersion: window.__pokerogueWeb.game }; // ohne sie verwirft das Spiel alle Einstellungen
      localStorage.setItem("settings", JSON.stringify(settings));
      localStorage.setItem(DONE, "1");
    } catch (err) {
      console.warn("Einstellung fuer Musik nicht gesetzt", err);
    }
  }

  function install(scene) {
    const { sound, cache } = scene;
    const { context } = sound;
    if (!context) return; // ohne Web Audio
    // Nur das zuletzt verlangte Stueck wartet, aeltere braucht das Spiel dann nicht mehr
    let waiting = null;
    // sound.mute liefert den neuen Wert erst, wenn der Ton-Thread ihn uebernommen hat, die Meldung sofort
    let muted = sound.mute;
    const audible = () => context.state === "running" && !muted;
    const proceed = () => {
      if (!waiting || !audible()) return;
      const start = waiting;
      waiting = null;
      start();
    };
    context.addEventListener("statechange", proceed);
    sound.on("mute", (_sound, value) => {
      muted = value;
      proceed();
    });
    const replace = (name, tidy) => {
      const original = scene[name].bind(scene);
      const load = async (key, ...rest) => {
        const result = await original(key, ...rest);
        setTimeout(tidy, 1_000, key);
        return result;
      };
      scene[name] = (...args) =>
        audible() ? load(...args) : new Promise((resolve, reject) => (waiting = () => load(...args).then(resolve, reject)));
    };
    replace("loadBgm", key => {
      if (!sound.sounds.some(s => s.key === key)) cache.audio.remove(key);
    });
    // Das laufende Stueck haelt seine Daten selbst
    replace("loadBgmBytes", key => cache.binary.remove(key));

    const since = new WeakMap(); // Klang -> seit wann er ohne Ton "spielt"
    setInterval(() => {
      if (context.state === "running") return;
      const now = performance.now();
      for (const s of sound.sounds) {
        if (!s.isPlaying || s.loop) continue;
        if (!since.has(s)) since.set(s, now);
        else if (now - since.get(s) > (s.duration / s.totalRate) * 1_000) {
          since.delete(s);
          s.hasEnded = true; // wie Phaser nach dem letzten Ton: meldet das Ende und raeumt auf
        }
      }
    }, 500);
  }

  const search = setInterval(() => {
    const scene = globalThis.__pokerogue?.game?.scene?.getScene?.("battle");
    if (!scene?.sound || !scene.cache) return;
    clearInterval(search);
    install(scene);
  }, 20);
})();
