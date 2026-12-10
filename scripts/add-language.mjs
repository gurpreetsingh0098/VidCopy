import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const code = process.argv[2];
if (!code || !/^[a-z0-9_+-]+$/i.test(code)) {
  console.error("Usage: npm run add-lang -- <tesseract-language-code>");
  process.exit(1);
}
const outputDir = path.join(root, "vendor", "tessdata");
await fs.mkdir(outputDir, { recursive: true });
const output = path.join(outputDir, `${code}.traineddata.gz`);
const url = `https://tessdata.projectnaptha.com/4.0.0/${code}.traineddata.gz`;
const response = await fetch(url);
if (!response.ok) throw new Error(`Could not download ${code}: HTTP ${response.status}`);
await fs.writeFile(output, Buffer.from(await response.arrayBuffer()));
console.log(`Added ${code} model to ${output}. Run npm run build to package it.`);
