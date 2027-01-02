// The licences of everything the built site contains, as dist/licenses.txt: the libraries and the font
// ask for their notice to travel with every copy.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const FONT = "src/assets/fonts/Commissioner-OFL.txt";

/** [name, version, licence, text] of every library that is not only a build tool. */
function libraries(root) {
  const { packages } = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"));
  return Object.entries(packages)
    .filter(([path, p]) => path && !p.dev && !p.devOptional && !p.optional && !p.peer && !path.includes("/@types/"))
    .map(([path, p]) => {
      const dir = join(root, path);
      const files = existsSync(dir) ? readdirSync(dir) : [];
      const own = files.find((f) => /^(licen[cs]e|copying)/i.test(f));
      const readme = files.find((f) => /^readme/i.test(f));
      const name = path.slice(path.lastIndexOf("node_modules/") + "node_modules/".length);
      const read = (file) => readFileSync(join(dir, file), "utf8");
      // A few small ones have the licence only at the end of their readme
      const text = own ? read(own) : readme ? (read(readme).match(/^#+ licen[cs]e[^]*/im)?.[0] ?? "") : "";
      return [name, p.version, p.license, text.trim()];
    });
}

export function licenseText(root) {
  const line = "-".repeat(80);
  const parts = libraries(root).map(([name, version, license, text]) => `${name} ${version} (${license})\n\n${text}`);
  parts.push(`Commissioner, the font (OFL-1.1)\n\n${readFileSync(join(root, FONT), "utf8").trim()}`);
  return `Parleyway uses the works below, each under its own licence.\n\n${line}\n${parts.join(`\n\n${line}\n`)}\n`;
}

export default function licenses() {
  let root = ".";
  return {
    name: "licenses",
    apply: "build",
    configResolved(config) {
      root = config.root;
    },
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "licenses.txt", source: licenseText(root) });
    },
  };
}
