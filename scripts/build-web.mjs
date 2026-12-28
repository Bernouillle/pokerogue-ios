// Baut aus pokerogue/dist die Web-App fuer GitHub Pages nach site/.
//   node scripts/build-web.mjs --commit <sha> [--out site]
// Erwartet App/Resources/autopilot.js (siehe release.yml).

import { createHash } from "node:crypto";
import { copyFileSync, cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { parseArgs } from "node:util";
import { gzipSync } from "node:zlib";

const { values: args } = parseArgs({ options: { commit: { type: "string" }, out: { type: "string", default: "site" } } });
if (!args.commit) throw new Error("--commit fehlt");
const dist = "pokerogue/dist/";
const out = args.out;
const SKIP = /\.(ts|bat|ps1|tps)$|(^|\/)service-worker\.js$|(^|\/)\.[^/]+/;
const game = JSON.parse(readFileSync("pokerogue/package.json", "utf8")).version;
const hash = data => createHash("sha256").update(data).digest("hex").slice(0, 12);

rmSync(out, { recursive: true, force: true });
cpSync(dist, out, { recursive: true, filter: src => !SKIP.test(relative(dist, src).split(sep).join("/")) });
mkdirSync(join(out, "app"));
for (const file of ["app.js", "app.css", "text-upload.js", "ton.js", "waechter.js", "aufraeumen.js"]) copyFileSync(join("web", file), join(out, "app", file));
copyFileSync("App/Resources/bridge.js", join(out, "app", "bridge.js"));
copyFileSync("App/Resources/autopilot.js", join(out, "app", "autopilot.js"));
writeFileSync(
  join(out, "manifest.webmanifest"),
  JSON.stringify({
    name: "PokeRogue",
    short_name: "PokeRogue",
    lang: "de",
    scope: "./",
    start_url: "./spiel.html",
    display: "standalone",
    background_color: "#1f1b2e",
    theme_color: "#1f1b2e",
    icons: [
      { src: "logo128.png", sizes: "128x128", type: "image/png" },
      { src: "logo512.png", sizes: "512x512", type: "image/png" },
    ],
  }),
);

// Spielseite: index.html des Spiels mit unserem Rahmen
let page = readFileSync(join(dist, "index.html"), "utf8");
function swap(pattern, replacement) {
  if (!pattern.test(page)) throw new Error(`index.html hat sich geaendert, nicht gefunden: ${pattern}`);
  page = page.replace(pattern, () => replacement);
}
swap(/<script>\s*if \("serviceWorker" in navigator\)[\s\S]*?<\/script>/, "");
swap(/<link rel="canonical"[^>]*>/, '<meta name="robots" content="noindex" />');
swap(
  /<\/title>/,
  `</title>
	<meta name="apple-mobile-web-app-title" content="PokeRogue" />
	<meta name="apple-mobile-web-app-capable" content="yes" />
	<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
	<link rel="stylesheet" href="./app/app.css" />
	<script>window.__pokerogueWeb = { id: "@ID@", game: ${JSON.stringify(game)}, shell: "@SHELL@" };</script>
	<script src="./app/waechter.js"></script>
	<script src="./app/text-upload.js"></script>
	<script src="./app/ton.js"></script>
	<script src="./app/aufraeumen.js"></script>
	<script src="./app/app.js"></script>
	<script src="./app/bridge.js"></script>`,
);
// Erst starten, wenn app.js alles vorbereitet hat
swap(/fetch\("\.\/asset-manifest\.json", \{ cache: "no-store" \}\)/, 'window.__pokerogueWeb.ready.then(() => fetch("./asset-manifest.json"))');
rmSync(join(out, "index.html"));
copyFileSync("web/index.html", join(out, "index.html"));

// spiel.html ist nur ein Rahmen, das Spiel laeuft darin als kern.html. Laedt sich das Spiel neu, bleibt der
// Rahmen stehen und mit ihm die Erlaubnis von Safari, den Bildschirm anzulassen (siehe lockScreen in app.js).
const metas = page.split("</head>")[0].match(/<title>.*?<\/title>|<meta name="(?:apple-|viewport|theme-color|robots)[^>]*>|<link rel="(?:apple-touch-icon|shortcut icon|manifest)"[^>]*>/g);
if (!metas.some(tag => tag.includes("viewport")) || !metas.some(tag => tag.includes("manifest"))) throw new Error("index.html hat sich geaendert: Kopfzeilen fehlen");
const shell = readFileSync("web/rahmen.html", "utf8").replace("<!-- KOPF -->", () => metas.join("\n    "));
const shellId = hash(shell);
page = page.replace("@SHELL@", shellId);
writeFileSync(join(out, "spiel.html"), shell.replace("@SHELL@", shellId));

const files = {};
for (const entry of readdirSync(out, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile()) continue;
  const full = join(entry.parentPath, entry.name);
  files[relative(out, full).split(sep).join("/")] = hash(readFileSync(full));
}
const sorted = Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1)));
const id = hash(JSON.stringify(sorted) + page);
page = page.replace("@ID@", id);
writeFileSync(join(out, "kern.html"), page);
sorted["kern.html"] = hash(page);

// Pakete: viele kleine Dateien in einem Abruf (Aufbau siehe loadPack in web/sw.js)
const PACKS = {
  // was das Spiel bis zum Titelbildschirm laedt
  start:
    /^([^/]+$|app\/|assets\/|fonts\/|locales\/(en|de)\/|audio\/(se|ui)\/|images\/[^/]+$|images\/(cg|egg|inputs)\/|images\/ui\/(?!.*text_images\/(?!en\/|de\/)))/,
  // was in Kaempfen staendig nachgeladen wird
  kampf:
    /^(battle-anims\/|images\/(battle_anims|effects|trainer|arenas|items|pokeball|character|mystery-encounters)\/|audio\/cry\/|audio\/bgm\/bw\/heal)/,
};
const packs = {};
mkdirSync(join(out, "packs"));
for (const [name, pattern] of Object.entries(PACKS)) {
  const paths = Object.keys(sorted).filter(path => pattern.test(path) && !path.endsWith(".mp4"));
  const bodies = paths.map(path => readFileSync(join(out, path)));
  const data = gzipSync(Buffer.concat(bodies), { level: 9 });
  const url = `packs/${name}-${hash(data)}.bin`;
  writeFileSync(join(out, url), data);
  packs[name] = { url, size: data.length, paths: paths.map((path, i) => [path, bodies[i].length]) };
  console.log(`Paket ${name}: ${paths.length} Dateien, ${(data.length / 1e6).toFixed(1)} MB`);
}

copyFileSync("web/sw.js", join(out, "sw.js"));
writeFileSync(join(out, "files.json"), JSON.stringify({ id, files: sorted, packs }));
writeFileSync(join(out, "version.json"), JSON.stringify({ id, game, commit: args.commit }));
console.log({ id, game, files: Object.keys(sorted).length });
