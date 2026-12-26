import { chromium } from "playwright";
import { readFileSync } from "node:fs";
const b = await chromium.launch(),
  p = await b.newPage({ viewport: { width: 1024, height: 1024 } });
const font = readFileSync(
  "node_modules/@expo-google-fonts/dela-gothic-one/400Regular/DelaGothicOne_400Regular.ttf",
).toString("base64");
await p.setContent(
  `<style>@font-face{font-family:Dela;src:url(data:font/ttf;base64,${font})}body{margin:0;background:#0b0b0d;color:#ffda16;font:273px/1 Dela;display:grid;place-items:center}div{transform:skew(-9deg);letter-spacing:-.075em;margin-right:.075em}section{display:flex;align-items:center;justify-content:center;gap:22px;margin:28px 0 0 18px;font:168px/1.1 Dela;letter-spacing:.03em}i{width:195px;height:36px;background:#ffda16;border-block:20px solid #0b0b0d;box-shadow:0 13px #ffda16,0 -13px #ffda16}</style><div>カブト<section><i></i>MC<i></i></section></div>`,
);
await p.evaluate(() => document.fonts.ready);
await p.screenshot({ path: "assets/icon.png" });
await b.close();
