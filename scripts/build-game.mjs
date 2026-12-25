// Baut PokeRogue im offiziellen App-Modus (kein Login, Spielstaende lokal) nach pokerogue/dist.
//   node scripts/build-game.mjs <commit>
// Setzt wie die Desktop-App den Haken window.__pokerogue = { game } ein (Startpruefung, Autopilot).

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const game = join(root, "pokerogue");
const dist = join(game, "dist");
const commit = process.argv[2];
if (!/^[0-9a-f]{40}$/.test(commit ?? "")) throw new Error("Aufruf: build-game.mjs <40-stelliger Commit>");

const HOOK_ANCHOR = "  game.sound.pauseOnBlur = isMobile();";
const HOOK_LINE = "  (globalThis as any).__pokerogue = { game }; // pokerogue-ios";

function run(cmd, args) {
  console.log(`> ${cmd} ${args.join(" ")}`);
  execFileSync(cmd, args, { cwd: game, stdio: "inherit" });
}

if (!existsSync(join(game, ".git"))) {
  mkdirSync(game, { recursive: true });
  run("git", ["init", "-q"]);
  run("git", ["remote", "add", "origin", "https://github.com/pagefaultgames/pokerogue.git"]);
}
run("git", ["fetch", "-q", "--depth", "1", "origin", commit]);
run("git", ["checkout", "-q", "-f", commit]);
run("git", ["submodule", "update", "--init", "--depth", "1", "--recursive"]);
run("pnpm", ["install", "--frozen-lockfile", "--ignore-scripts"]);

const mainTs = join(game, "src", "main.ts");
const original = readFileSync(mainTs, "utf8");
if (!original.includes(HOOK_ANCHOR)) {
  throw new Error(`Haken-Stelle "${HOOK_ANCHOR.trim()}" fehlt in src/main.ts: build-game.mjs anpassen.`);
}
try {
  writeFileSync(mainTs, original.replace(HOOK_ANCHOR, `${HOOK_LINE}\n${HOOK_ANCHOR}`));
  rmSync(dist, { recursive: true, force: true });
  run("pnpm", ["exec", "vite", "build", "--mode", "app"]);
} finally {
  writeFileSync(mainTs, original);
}

for (const file of readdirSync(dist, { recursive: true })) {
  if (file.endsWith(".map")) rmSync(join(dist, file));
}
