import { createHash } from "node:crypto";
import { cp, mkdir, readdir, readFile, writeFile } from "node:fs/promises";

const dist = new URL("../dist/", import.meta.url);
await cp(new URL("../public/", import.meta.url), dist, { recursive: true });

// Version the entire browser module graph together. Relative worker imports
// then resolve within the same release as the HTML's scripts and stylesheet.
const files = (await readdir(dist)).filter((name) => /\.(css|js)$/.test(name)).sort();
const assets = await Promise.all(files.map(async (name) => ({
  name,
  contents: await readFile(new URL(name, dist)),
})));
const hash = createHash("sha256");
for (const { name, contents } of assets) {
  hash.update(name).update("\0").update(contents).update("\0");
}
const directory = "assets/" + hash.digest("hex").slice(0, 16) + "/";
const assetDirectory = new URL(directory, dist);
await mkdir(assetDirectory, { recursive: true });
await Promise.all(assets.map(({ name, contents }) => writeFile(new URL(name, assetDirectory), contents)));

const index = new URL("index.html", dist);
const html = await readFile(index, "utf8");
const assetNames = new Set(files);
await writeFile(index, html.replace(/\b(href|src)="([^"]+)"/g, (attribute, name, value) =>
  assetNames.has(value) ? `${name}="${directory}${value}"` : attribute,
));
