// Traegt eine neue App-Version in apps.json ein (Quelle fuer AltStore und SideStore).
//   node scripts/altstore-source.mjs <version> <build> <ipa-groesse> <beschreibung>
import { readFileSync, writeFileSync } from "node:fs";

const [version, buildVersion, size, localizedDescription] = process.argv.slice(2);
const source = JSON.parse(readFileSync("apps.json", "utf8"));
const app = source.apps[0];
app.versions = [
  {
    version,
    buildVersion,
    date: new Date().toISOString().replace(/\.\d+Z$/, "Z"),
    localizedDescription,
    downloadURL: `https://github.com/Bernouillle/pokerogue-ios/releases/download/v${version}/PokeRogue.ipa`,
    size: Number(size),
    minOSVersion: "16.4",
  },
  ...app.versions.filter(v => v.version !== version),
].slice(0, 5);
writeFileSync("apps.json", `${JSON.stringify(source, null, 2)}\n`);
