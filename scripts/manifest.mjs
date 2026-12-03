// The package manifest of a built image, read by its own dpkg in unkernel:
// one line per installed package, tab-separated:
//   package  version  architecture  source  source-version  built-using
//   node scripts/manifest.mjs IMAGE OUT.tsv
import { createKernel } from "unkernel/node";
import { writeFileSync } from "node:fs";

const [image, out] = process.argv.slice(2);
if (!image || !out) { console.error("usage: manifest.mjs IMAGE OUT.tsv"); process.exit(2); }
const vm = await createKernel({ distro: image, memoryMiB: 1024 });
let code = 1;
try {
  const r = await vm.exec("dpkg-query", ["-W", "-f",
    "${db:Status-Abbrev}\t${Package}\t${Version}\t${Architecture}\t${source:Package}\t${source:Version}\t${Built-Using}\n"]);
  if (r.exitCode !== 0) throw new Error(r.stderr);
  const rows = r.stdout.split("\n").filter((l) => l.startsWith("ii ")).map((l) => l.split("\t").slice(1).join("\t"));
  writeFileSync(out, "package\tversion\tarch\tsource\tsource_version\tbuilt_using\n" + rows.sort().join("\n") + "\n");
  console.error(`manifest: ${rows.length} packages -> ${out}`);
  code = 0;
} catch (e) {
  console.error("manifest:", e.message);
} finally {
  vm.write("sudo poweroff\n");
  await Promise.race([vm.exited, new Promise((r) => setTimeout(r, 15000))]);
  process.exit(code);
}
