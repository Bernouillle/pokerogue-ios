// Gibt den Speicher des Spiels frei, bevor es sich neu laedt. Sonst haelt Safari Bilder, Toene und Grafik des
// alten Spiels noch eine Weile fest, waehrend das neue schon laedt: kurz doppelter Bedarf, und iOS beendet die App.
(() => {
  "use strict";
  addEventListener("pagehide", () => {
    const { game } = globalThis.__pokerogue ?? {};
    if (!game) return;
    try {
      game.loop?.stop();
      const { cache, renderer, sound, textures } = game;
      for (const key of cache.audio.getKeys()) cache.audio.remove(key);
      for (const s of sound.sounds) s.audioBuffer = null;
      sound.context?.close();
      for (const { source } of Object.values(textures.list)) {
        for (const { image } of source) if (image instanceof HTMLCanvasElement) image.width = image.height = 0;
      }
      renderer.gl?.getExtension("WEBGL_lose_context")?.loseContext();
    } catch (err) {
      console.warn("Speicher nicht freigegeben", err);
    }
  });
  // Holt Safari die Seite doch wieder hervor, ist das Spiel nicht mehr da
  addEventListener("pageshow", event => event.persisted && location.reload());
})();
