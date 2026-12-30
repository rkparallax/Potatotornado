// Builds dist/potato-tornado.html (one offline file) from src/. Node 18+, no dependencies.
const fs = require("fs"), path = require("path");
const src = p => fs.readFileSync(path.join(__dirname, "..", "src", p), "utf8");
const parts = { "/*STYLE*/": src("style.css"), "<!--GUIDE-->": src("guide.html"), "//GEN": src("gen.js"), "//INFO": src("info.js"), "//UI": src("ui.js"), "//MAP": src("map.js") };
let html = src("shell.html");
for (const [k, v] of Object.entries(parts)){
  if (html.split(k).length !== 2) throw new Error("placeholder missing or repeated: " + k);
  if (k.startsWith("//") && /<\/script/i.test(v)) throw new Error(k + " contains </script");
  html = html.replace(k, () => v);
}
fs.mkdirSync(path.join(__dirname, "..", "dist"), { recursive: true });
fs.writeFileSync(path.join(__dirname, "..", "dist", "potato-tornado.html"), html);
console.log("dist/potato-tornado.html", (html.length / 1024).toFixed(0) + " KB");
