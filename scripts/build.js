const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const root = path.resolve(__dirname, "..");
const version = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;
const output = path.join(root, "dist", `OrbDesk-${version}`);
const electron = path.join(root, "node_modules", "electron", "dist");
if (!fs.existsSync(path.join(electron, "electron.exe"))) {
  throw new Error("Electron runtime missing. Run node node_modules/electron/install.js first.");
}
fs.mkdirSync(path.dirname(output), { recursive: true });
fs.cpSync(electron, output, { recursive: true, force: true });
const exeSrc = path.join(output, "electron.exe");
const exeDst = path.join(output, "OrbDesk.exe");
if (fs.existsSync(exeDst)) fs.rmSync(exeDst, { force: true });
if (fs.existsSync(exeSrc)) fs.renameSync(exeSrc, exeDst);
const application = path.join(output, "resources", "app");
fs.mkdirSync(application, { recursive: true });
for (const file of ["src"]) {
  fs.cpSync(path.join(root, file), path.join(application, file), { recursive: true });
}
const metadata = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
metadata.main = "src/main.cjs";
delete metadata.devDependencies;
delete metadata.scripts;
fs.writeFileSync(path.join(application, "package.json"), JSON.stringify(metadata, null, 2));
const hashes = [];
function inspect(directory) {
  for (const item of fs.readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, item.name);
    if (item.isDirectory()) inspect(full);
    else hashes.push(crypto.createHash("sha256").update(fs.readFileSync(full)).digest("hex") + "  " + path.relative(output, full));
  }
}
inspect(output);
fs.writeFileSync(path.join(root, "dist", "SHA256SUMS.txt"), hashes.sort().join("\n") + "\n");
console.log("Built " + path.join(output, "OrbDesk.exe"));
