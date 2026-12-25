// Verpackt pokerogue/dist fuer die App.
//
//   node scripts/pack.mjs --commit <sha> [--dist pokerogue/dist] [--out out] [--previous manifest-N.bin]
//
// Ergebnis in out/:
//   base.bin, base-manifest.json   das ganze Spiel, wird in die App eingebaut
//   nur wenn sich gegenueber --previous Dateien geaendert haben (oder ohne --previous):
//   manifest-N.bin                 Verzeichnis der Version N (raw deflate)
//   pack-N.bin                     nur die in N neuen oder geaenderten Dateien (nicht bei N = 1)
//   latest.json                    Zeiger auf N, wird zuletzt hochgeladen
//   result.json                    { content, changed, newFiles, packBytes }
//
// Eine Datei gehoert zu dem Paket k, seit dem sie ununterbrochen im Spiel ist. Eine App mit eingebauter
// Version B hat sie also entweder selbst (k <= B) oder laedt Paket k nach. Paket 1 gibt es deshalb nie:
// jede App bringt mindestens Version 1 mit.

import { createHash } from "node:crypto";
import { closeSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { join, sep } from "node:path";
import { parseArgs } from "node:util";
import { deflateRawSync, inflateRawSync } from "node:zlib";

const FORMAT = 1;
const { values: args } = parseArgs({
  options: {
    commit: { type: "string" },
    dist: { type: "string", default: "pokerogue/dist" },
    out: { type: "string", default: "out" },
    previous: { type: "string" },
    game: { type: "string" },
  },
});
if (!args.commit) throw new Error("--commit fehlt");

// Quelltexte der Uebersetzungen und Werkzeuge, die das Spiel nie laedt
const SKIP = /\.(ts|bat|ps1|tps)$|(^|\/)service-worker\.js$|(^|\/)\.[^/]*(\/|$)/;
// Schon komprimiert: nochmal packen kostet nur Zeit
const STORED = /\.(png|mp3|m4a|mp4)$/;

const game = args.game ?? JSON.parse(readFileSync("pokerogue/package.json", "utf8")).version;
const sha = (data, length = 64) => createHash("sha256").update(data).digest("hex").slice(0, length);

rmSync(args.out, { recursive: true, force: true });
mkdirSync(args.out, { recursive: true });

class PackWriter {
  constructor(name) {
    this.name = name;
    this.fd = openSync(join(args.out, name), "w");
    this.hash = createHash("sha256");
    this.size = 0;
    this.seen = new Map();
  }

  /** Gibt [offset, gespeicherte Laenge, Laenge] zurueck; gleiche Inhalte nur einmal. */
  add(hash, path, data) {
    let place = this.seen.get(hash);
    if (!place) {
      const packed = STORED.test(path) ? data : deflateRawSync(data, { level: 9 });
      const body = packed.length < data.length ? packed : data;
      if (body.length) writeSync(this.fd, body);
      this.hash.update(body);
      place = [this.size, body.length, data.length];
      this.size += body.length;
      this.seen.set(hash, place);
    }
    return place;
  }

  close() {
    closeSync(this.fd);
    return { size: this.size, sha256: this.hash.digest("hex") };
  }
}

const paths = readdirSync(args.dist, { recursive: true, withFileTypes: true })
  .filter(e => e.isFile())
  .map(e => join(e.parentPath, e.name).slice(join(args.dist, "/").length).split(sep).join("/"))
  .filter(p => !SKIP.test(p))
  .sort();

const previous = args.previous ? JSON.parse(inflateRawSync(readFileSync(args.previous)).toString()) : null;
if (previous && previous.format !== FORMAT) throw new Error(`Unbekanntes Format ${previous.format}`);
const next = (previous?.content ?? 0) + 1;

// Inhalt -> Eintrag der vorigen Version (auch fuer umbenannte Dateien)
const known = new Map(Object.values(previous?.files ?? {}).map(e => [e[0], e]));

const base = new PackWriter("base.bin");
const delta = new PackWriter(`pack-${next}.bin`);
const baseFiles = {};
const files = {};
let newFiles = 0;
let changed = !previous || Object.keys(previous.files).length !== paths.length;
for (const path of paths) {
  const data = readFileSync(join(args.dist, path));
  const hash = sha(data, 32);
  const inBase = base.add(hash, path, data);
  baseFiles[path] = [hash, ...inBase];
  if (previous?.files[path]?.[0] !== hash) changed = true;
  const old = known.get(hash);
  if (old) {
    files[path] = old;
  } else if (next === 1) {
    files[path] = [hash, 1, ...inBase];
  } else {
    if (!delta.seen.has(hash)) newFiles++;
    files[path] = [hash, next, ...delta.add(hash, path, data)];
  }
}
base.close();
const deltaInfo = delta.close();
if (!files["index.html"]) throw new Error(`${args.dist}/index.html fehlt`);

const content = changed ? next : previous.content;
const head = { format: FORMAT, content, game, commit: args.commit };
for (const entry of Object.values(baseFiles)) entry.splice(1, 0, content);
writeFileSync(join(args.out, "base-manifest.json"), JSON.stringify({ ...head, packs: {}, files: baseFiles }));

if (!changed || delta.size === 0) rmSync(join(args.out, delta.name));
if (changed) {
  const used = new Set(Object.values(files).map(e => e[1]));
  const packs = Object.fromEntries(Object.entries(previous?.packs ?? {}).filter(([id]) => used.has(Number(id))));
  if (delta.size > 0) packs[next] = deltaInfo;
  const manifest = deflateRawSync(JSON.stringify({ ...head, packs, files }), { level: 9 });
  const name = `manifest-${content}.bin`;
  writeFileSync(join(args.out, name), manifest);
  writeFileSync(join(args.out, "latest.json"), JSON.stringify({ ...head, manifest: { name, sha256: sha(manifest) } }, null, 2));
}
const result = { content, game, changed, files: paths.length, newFiles, packBytes: delta.size, baseBytes: base.size };
writeFileSync(join(args.out, "result.json"), JSON.stringify(result, null, 2));
console.log(result);
