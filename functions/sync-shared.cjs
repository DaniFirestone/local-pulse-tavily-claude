// Keeps functions/ in step with web/: plan.js (ES module → CommonJS) and demo-data.json (copied as is).
// Edit the files in web/, never these copies. Runs on every deploy.
const fs = require("fs");
const path = require("path");
const src = fs.readFileSync(path.join(__dirname, "..", "web", "plan.js"), "utf8");
const names = [...src.matchAll(/^export function (\w+)/gm)].map((m) => m[1]);
const out = "// GENERATED from web/plan.js by `npm run sync`. Do not edit here.\n" +
  src.replace(/^export function /gm, "function ") + `\nmodule.exports = { ${names.join(", ")} };\n`;
fs.writeFileSync(path.join(__dirname, "plan.js"), out);
fs.copyFileSync(path.join(__dirname, "..", "web", "demo-data.json"), path.join(__dirname, "demo-data.json"));
console.log("synced plan.js and demo-data.json");
