// Schnellerer Aufbau in Safari. Das Spiel legt beim Start rund 2500 Texte an, jeder auf einer eigenen
// Zeichenflaeche, und kopiert sie dabei etwa 7600-mal in Grafiktexturen (texImage2D). Safari braucht je
// Kopie gut 1 ms, zusammen 7 bis 10 Sekunden, in denen der Ladebildschirm steht. Die meisten Texte sind
// aber leer oder gerade nicht zu sehen. Deshalb hier:
//   - leere Zeichenflaechen: nur Platz reservieren, nichts kopieren
//   - Texte: erst kopieren, wenn die Textur wirklich gezeichnet wird (mehrere Aenderungen = eine Kopie)
//   - alles andere unveraendert
(() => {
  "use strict";
  const drawn = new WeakSet(); // Zeichenflaechen, auf die schon etwas gemalt wurde
  const text = new WeakSet(); // ... die Text enthalten
  const mixed = new WeakSet(); // ... die auch Bilder enthalten: nie aufschieben

  const context2d = CanvasRenderingContext2D.prototype;
  const watch = (names, ...sets) => {
    for (const name of names) {
      const original = context2d[name];
      context2d[name] = function (...args) {
        for (const set of sets) set.add(this.canvas);
        return original.apply(this, args);
      };
    }
  };
  watch(["fillText", "strokeText"], drawn, text);
  watch(["fillRect", "strokeRect", "fill", "stroke"], drawn);
  watch(["drawImage", "putImageData"], drawn, mixed);

  const getContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
    const gl = getContext.call(this, type, ...rest);
    if (gl && /^(webgl2?|experimental-webgl)$/.test(type) && !gl.__textUpload) patch(gl);
    return gl;
  };

  function patch(gl) {
    gl.__textUpload = true;
    const raw = {};
    const replace = (name, make) => {
      if (typeof gl[name] !== "function") return;
      raw[name] = gl[name].bind(gl);
      gl[name] = make(raw[name]);
    };
    const T2D = gl.TEXTURE_2D;
    const FLAGS = [gl.UNPACK_FLIP_Y_WEBGL, gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL];
    const flags = new Map(FLAGS.map(name => [name, false]));
    const bound = []; // je Textureinheit die gebundene Textur
    const waiting = new Map(); // Textur -> aufgeschobene Kopie
    let unit = 0;
    let due = false; // eine wartende Textur ist gebunden

    function flush() {
      due = false;
      const before = unit;
      const flagsBefore = new Map(flags);
      for (let i = 0; i < bound.length; i++) {
        const job = waiting.get(bound[i]);
        if (!job) continue;
        waiting.delete(bound[i]);
        raw.activeTexture(gl.TEXTURE0 + i);
        for (const [name, value] of job.flags) raw.pixelStorei(name, value);
        raw.texImage2D(...job.args);
      }
      raw.activeTexture(gl.TEXTURE0 + before);
      for (const [name, value] of flagsBefore) raw.pixelStorei(name, value);
    }

    replace("activeTexture", f => id => {
      unit = id - gl.TEXTURE0;
      f(id);
    });
    replace("bindTexture", f => (target, texture) => {
      if (target === T2D) {
        bound[unit] = texture;
        if (waiting.has(texture)) due = true;
      }
      f(target, texture);
    });
    replace("deleteTexture", f => texture => {
      waiting.delete(texture);
      for (let i = 0; i < bound.length; i++) if (bound[i] === texture) bound[i] = null;
      f(texture);
    });
    replace("pixelStorei", f => (name, value) => {
      if (flags.has(name)) flags.set(name, value);
      f(name, value);
    });
    replace("texImage2D", f => (...args) => {
      const [target, level, internalFormat, format, type, source] = args;
      const texture = bound[unit];
      if (target !== T2D || !texture) return f(...args);
      waiting.delete(texture); // wird jetzt ersetzt
      const plain = args.length === 6 && level === 0 && source instanceof HTMLCanvasElement && source.width > 0 && source.height > 0;
      if (plain && !drawn.has(source)) return f(target, level, internalFormat, source.width, source.height, 0, format, type, null);
      if (plain && text.has(source) && !mixed.has(source)) {
        waiting.set(texture, { args, flags: new Map(flags) });
        due = true;
        return;
      }
      f(...args);
    });
    // Alles, was den Inhalt einer Textur braucht
    for (const name of [
      "drawArrays", "drawElements", "drawArraysInstanced", "drawElementsInstanced", "drawRangeElements",
      "generateMipmap", "texSubImage2D", "copyTexSubImage2D",
    ]) {
      replace(name, f => (...args) => {
        if (due) flush();
        return f(...args);
      });
    }
    // WebGL 1 zeichnet Instanzen ueber eine Erweiterung
    replace("getExtension", f => name => {
      const extension = f(name);
      if (name === "ANGLE_instanced_arrays" && extension && !extension.__textUpload) {
        extension.__textUpload = true;
        for (const method of ["drawArraysInstancedANGLE", "drawElementsInstancedANGLE"]) {
          const original = extension[method].bind(extension);
          extension[method] = (...args) => {
            if (due) flush();
            return original(...args);
          };
        }
      }
      return extension;
    });
    // Nach einem Kontextverlust (App im Hintergrund) legt das Spiel alle Texturen neu an.
    gl.canvas.addEventListener("webglcontextlost", () => {
      waiting.clear();
      bound.length = 0;
      due = false;
    });
    // Zustand gilt nach der Wiederherstellung wieder als Anfangszustand
    gl.canvas.addEventListener(
      "webglcontextrestored",
      () => {
        unit = 0;
        for (const name of FLAGS) flags.set(name, false);
      },
      { capture: true },
    );
  }
})();
