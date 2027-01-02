import { build } from "esbuild";
import { readFileSync, writeFileSync, mkdirSync, copyFileSync } from "node:fs";
const text = (f) => readFileSync(f, "utf8");
const target = process.argv.includes("--site") ? "site/worker" : "dist";
mkdirSync(target, { recursive: true });
const contact = process.env.SUPPORT_EMAIL ?? "";
if (contact && !/^[\w.+-]+@[\w.-]+\.[a-zA-Z]+$/.test(contact))
  throw Error("Invalid support email");
if (target === "site/worker" && !contact)
  throw Error("Public support email required");
const { outputFiles } = await build({
  entryPoints: ["entry.web.js"],
  bundle: true,
  outdir: "dist",
  write: false,
  minify: true,
  format: "iife",
  target: "safari16.4",
  loader: { ".png": "dataurl", ".woff2": "dataurl" },
});
const content = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text;
const icon = readFileSync("assets/icon.png").toString("base64");
const html = `<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="theme-color" content="#09090b"><meta name="apple-mobile-web-app-capable" content="yes"><link rel="apple-touch-icon" href="data:image/png;base64,${icon}"><title>カブトMCバトル</title><style>${content(".css")}</style><body><div id="root"></div><script>${content(".js").replaceAll("</script", "<\\/script")}</script></body></html>`;
const {
  outputFiles: [service],
} = await build({
  entryPoints: ["worker/service.mjs"],
  bundle: true,
  write: false,
  target: "es2022",
  format: "esm",
  define: { SUPPORT_EMAIL: JSON.stringify(contact) },
});
const code =
  "const FALLBACK_WAV=" +
  JSON.stringify(readFileSync("assets/hatenko.wav").toString("base64")) +
  ", HTML=" +
  JSON.stringify(html) +
  ", WORKLET=" +
  JSON.stringify(text("public/booth.js")) +
  ";\n" +
  service.text;
if (target === "site/worker") {
  mkdirSync("site/drizzle", { recursive: true });
  copyFileSync("drizzle/0000_arena.sql", "site/drizzle/0000_arena.sql");
  writeFileSync(
    "site/README.md",
    "# カブトMCバトル\n\nWorker for https://github.com/kabutochoo/kabuto-mc. The site uses D1 for matching, votes and reports. WebRTC audio uses direct connections or encrypted TURN relay. The Worker never handles media.\n",
  );
  writeFileSync(target + "/index.js", code);
} else writeFileSync(target + "/index.mjs", code);
console.log("Built", target, Buffer.byteLength(code), "bytes");
