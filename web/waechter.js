// Verhindert Haenger, auf die das Spiel selbst nicht reagiert, und schreibt mit, was zuletzt geschah.
// Das Spiel wartet ohne Zeitgrenze auf Bilder, Toene und das Ende der Heilmusik. Auf dem Handy kann
// jedes davon ausbleiben (Funkloch, Anruf, App-Wechsel); dann ginge es nie weiter. Deshalb hier:
//   - Datei bewegt sich 6 s nicht: neu anfordern, nach drei Versuchen ohne sie weiterspielen
//   - Ton steht: wieder anwerfen
//   - Heilmusik endet nicht: Heilung beenden. Nach einem Neuladen ohne Beruehrung sperrt Safari den Ton,
//     dann endet sie nie. Der Autopilot laedt nach rund 10 s neu, also muss es vorher weitergehen.
// Gezaehlt wird nur, solange die App sichtbar ist.
(() => {
  "use strict";
  const TICK_MS = 500;
  const ticks = seconds => (seconds * 1000) / TICK_MS;
  const FILE_STALLED = ticks(6);
  const AUDIO_STALLED = ticks(2);
  const HEAL_STALLED = ticks(6);
  const HEAL_SILENT = ticks(2); // ohne Ton
  const KEEP = 200;

  const lines = [];
  const started = new Date().toISOString();
  function note(text) {
    lines.push(`${new Date().toISOString().slice(11, 19)} ${String(text).slice(0, 400)}`);
    if (lines.length > KEEP) lines.shift();
  }
  addEventListener("error", event => note(`Fehler: ${event.message ?? "Datei"} ${event.error?.stack ?? event.target?.src ?? ""}`), true);
  addEventListener("unhandledrejection", event => note(`Fehler (Promise): ${event.reason?.stack ?? event.reason}`));
  document.addEventListener("visibilitychange", () => note(`App ${document.visibilityState === "visible" ? "sichtbar" : "im Hintergrund"}`));
  for (const level of ["warn", "error"]) {
    const original = console[level];
    console[level] = (...args) => {
      note(`${level}: ${args.map(a => a?.stack ?? a).join(" ")}`);
      original.apply(console, args);
    };
  }

  const game = () => globalThis.__pokerogue?.game;
  const battle = () => game()?.scene?.getScene?.("battle");
  const phaseOf = scene => scene?.phaseManager?.getCurrentPhase?.();

  // --- Dateien ----------------------------------------------------------------
  const files = new Map(); // Datei -> { xhr, mark, idle, tries }
  function watchFiles(loader) {
    const active = new Set([...(loader.inflight ?? []), ...(loader.queue ?? [])]);
    for (const file of files.keys()) if (!active.has(file)) files.delete(file);
    for (const file of active) {
      const seen = files.get(file) ?? { idle: 0, tries: 0, loaded: 0 };
      files.set(file, seen);
      const xhr = file.xhrLoader;
      if (xhr && xhr !== seen.xhr) {
        seen.xhr = xhr;
        xhr.addEventListener?.("progress", event => (seen.loaded = event.loaded));
      }
      const mark = `${file.state}|${xhr?.readyState}|${seen.loaded}|${file.retries}`;
      seen.idle = mark === seen.mark ? seen.idle + 1 : 0;
      seen.mark = mark;
      if (seen.idle < FILE_STALLED) continue;
      seen.idle = 0;
      if (loader.queue.has(file)) {
        note(`Datei wird nicht fertig verarbeitet, ohne sie weiter: ${file.key}`);
        file.onProcessError();
      } else if (xhr) {
        // onError fordert neu an, solange Versuche uebrig sind, und gibt die Datei sonst auf
        file.retryAttempts = Math.min(file.retryAttempts ?? 0, 2 - seen.tries++);
        note(`Datei kommt nicht an (${file.retryAttempts > 0 ? "neuer Versuch" : "ohne sie weiter"}): ${file.key} ${file.src}`);
        xhr.onabort = null;
        file.onError(xhr);
        xhr.abort();
      }
    }
  }

  // --- Ton ----------------------------------------------------------------------
  let audioTime = -1;
  let audioIdle = 0;
  function watchAudio(sound) {
    const context = sound?.context;
    if (!context || sound.locked || context.state === "closed") return;
    audioIdle = context.currentTime === audioTime ? audioIdle + 1 : 0;
    audioTime = context.currentTime;
    if (audioIdle < AUDIO_STALLED) return;
    audioIdle = 0;
    note(`Ton steht (${context.state}), wird neu gestartet`);
    // Safari meldet nach einer Unterbrechung manchmal "running", obwohl die Uhr steht
    const ready = context.state === "running" ? context.suspend() : Promise.resolve();
    ready.then(() => context.resume()).catch(err => note(`Ton: ${err}`));
  }
  // Safari erlaubt den Neustart zum Teil nur bei einer Beruehrung
  for (const type of ["touchend", "pointerup"]) {
    addEventListener(
      type,
      () => {
        const sound = game()?.sound;
        if (sound?.context && !sound.locked && !["running", "closed"].includes(sound.context.state)) sound.context.resume().catch(() => {});
      },
      { capture: true, passive: true },
    );
  }

  // --- Phasen ---------------------------------------------------------------------
  let phase = null;
  let phaseTicks = 0;
  let healed = null;
  function watchPhase(scene) {
    const current = phaseOf(scene);
    if (current !== phase) {
      phase = current;
      phaseTicks = 0;
      note(`${current?.phaseName} (Welle ${scene.currentBattle?.waveIndex ?? "-"}, Runde ${scene.currentBattle?.turn ?? "-"})`);
      return;
    }
    phaseTicks++;
    if (current?.phaseName !== "PartyHealPhase" || current === healed) return;
    const { sound } = game();
    const silent = sound.locked || sound.mute || (sound.context && sound.context.state !== "running");
    if (phaseTicks < (silent ? HEAL_SILENT : HEAL_STALLED)) return;
    healed = current;
    note(`Heilmusik endet nicht${silent ? " (ohne Ton)" : ""}, weiter ohne sie`);
    current.end();
    current.end = () => {}; // falls die Musik doch noch endet
  }

  setInterval(() => {
    const scene = battle();
    if (!scene?.ui || document.visibilityState !== "visible") return;
    try {
      watchFiles(scene.load);
      watchAudio(game().sound);
      watchPhase(scene);
    } catch (err) {
      note(`Waechter: ${err.stack ?? err}`);
    }
  }, TICK_MS);

  /** Was gerade Speicher braucht, in MB: iOS nennt keinen Grund, wenn es die App beendet. */
  function memory() {
    const { cache, textures, sound } = game() ?? {};
    if (!cache || !textures) return null;
    const mb = bytes => Math.round(bytes / 1e6);
    const pictures = Object.values(textures.list).flatMap(texture => texture.source);
    // Auch Klaenge halten ihre Daten, wenn das Spiel sie schon aus dem Zwischenspeicher genommen hat
    const tracks = [...new Set([...cache.audio.getKeys().map(key => cache.audio.get(key)), ...(sound?.sounds ?? []).map(s => s.audioBuffer)])];
    return {
      bilder: pictures.length,
      bilderMB: mb(pictures.reduce((sum, s) => sum + s.width * s.height * 4, 0)),
      toene: tracks.length,
      toeneMB: mb(tracks.reduce((sum, t) => sum + (t?.length ?? 0) * (t?.numberOfChannels ?? 0) * 4, 0)),
      klingen: sound?.sounds?.length,
    };
  }

  /** Zustand als Text, fuer "Fehlerbericht teilen". */
  window.__bericht = () => {
    const scene = battle();
    const handler = scene?.ui?.getHandler?.();
    const { sound, renderer, loop } = game() ?? {};
    const state = {
      gestartet: started,
      jetzt: new Date().toISOString(),
      version: window.__pokerogueWeb,
      geraet: navigator.userAgent,
      online: navigator.onLine,
      offlineSpeicher: !!navigator.serviceWorker?.controller,
      phase: phaseOf(scene)?.phaseName,
      phaseSeitSekunden: (phaseTicks * TICK_MS) / 1000,
      welle: scene?.currentBattle?.waveIndex,
      runde: scene?.currentBattle?.turn,
      anzeige: `${scene?.ui?.mode} ${handler?.constructor?.name} wartet auf Eingabe: ${handler?.awaitingActionInput} aktiv: ${handler?.active}`,
      ueberblendung: scene?.ui?.overlayActive,
      animationen: scene?.tweens?.getTweens?.().length,
      dateienOffen: [...files.keys()].map(file => `${file.key} (Zustand ${file.state})`).slice(0, 20),
      ton: `${sound?.context?.state} gesperrt: ${sound?.locked}`,
      grafikVerloren: renderer?.gl?.isContextLost?.(),
      bilderJeSekunde: Math.round(loop?.actualFps ?? 0),
      speicher: memory(),
      autopilot: `${window.__autopilot?.version} laeuft: ${!!window.__autopilot?.running}`,
    };
    return `${JSON.stringify(state, null, 1)}\n\nVerlauf:\n${lines.join("\n")}\n\nAutopilot:\n${(window.__autopilot?.log ?? []).slice(-40).join("\n")}\n`;
  };
})();
