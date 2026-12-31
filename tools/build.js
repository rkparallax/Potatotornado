// Builds dist/potato-tornado.html (one offline file) from src/. Node 18+, no dependencies.
const fs = require("fs"), path = require("path");
const src = p => fs.readFileSync(path.join(__dirname, "..", "src", p), "utf8");
const gen = src("gen.js");
const VERSION = gen.match(/const PT_VERSION = "([^"]+)"/)[1];
const REPO = gen.match(/const REPO_URL = "([^"]+)"/)[1];
const parts = { "/*STYLE*/": src("style.css"), "<!--GUIDE-->": src("guide.html"), "//GEN": gen, "//INFO": src("info.js"), "//ICONS": src("icons.js"),
  "//UI": src("ui.js"), "//HISTORY": src("history.js"), "//REPORT": src("report.js"), "//MAP": src("map.js") };
let html = src("shell.html");
for (const [k, v] of Object.entries(parts)){
  if (html.split(k).length !== 2) throw new Error("placeholder missing or repeated: " + k);
  if (k.startsWith("//") && /<\/script/i.test(v)) throw new Error(k + " contains </script");
  html = html.replace(k, () => v);
}
html = html.split("{{VERSION}}").join(VERSION).split("{{REPO}}").join(REPO);
fs.mkdirSync(path.join(__dirname, "..", "dist"), { recursive: true });
fs.writeFileSync(path.join(__dirname, "..", "dist", "potato-tornado.html"), html);
console.log("dist/potato-tornado.html v" + VERSION, (html.length / 1024).toFixed(0) + " KB");
