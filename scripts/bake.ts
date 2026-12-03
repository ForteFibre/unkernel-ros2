// Installs extra packages into the image the way unkernel's Debian build
// does: boot the staged image (no data disk: the root overlay's upper layer
// is in RAM), apt-get install inside the guest, then bring out what the
// install created or changed in the upper layer as a tar, plus the list of
// whiteouts (deleted files). scripts/stage.sh merges both into the tree.
//
//   node scripts/bake.ts IMAGE OUT.tar OUT.gone PACKAGE...
import { createKernel, directBackend } from "unkernel/node";
import { writeFileSync } from "node:fs";
import { shutdown } from "./guest.ts";

const [image, outTar, outGone, ...pkgs] = process.argv.slice(2);
if (!image || !outTar || !outGone || pkgs.length === 0) {
  console.error("usage: bake.ts IMAGE OUT.tar OUT.gone PACKAGE...");
  process.exit(2);
}
const vm = await createKernel({ distro: image, net: directBackend(), memoryMiB: 3072 });
const root = (cmd: string) => vm.exec("bash", ["-c", cmd], { user: "root" });
const u = "/run/kw-lower/kw/tmp/upper";
let code = 1;
try {
  const t = Date.now();
  const r = await root(
    `set -e; [ -d ${u} ]; touch /tmp/kw-stamp; export DEBIAN_FRONTEND=noninteractive;
     { apt-get update -q && apt-get install -y -q --no-install-recommends ${pkgs.join(" ")}; } > /tmp/kw-log 2>&1 || { tail -30 /tmp/kw-log; exit 1; }
     tail -3 /tmp/kw-log
     [ "$(dpkg-query -W -f '\${db:Status-Abbrev}\\n' ${pkgs.join(" ")} | sort -u)" = 'ii ' ]`,
  );
  process.stderr.write(r.stdout + r.stderr);
  if (r.exitCode !== 0) throw new Error("apt-get install failed in the guest");
  console.error(`bake: installed ${pkgs.join(" ")} in ${((Date.now() - t) / 1000).toFixed(0)} s`);
  // What changed, without logs, apt's lists and caches, and per-machine files.
  const excl = [
    "./var/log/*", "./var/lib/apt/lists/*", "./var/cache/*", "./tmp/*", "./root/*", "./home/*",
    "./etc/machine-id", "./etc/resolv.conf", "./run/*",
  ].map((p) => `! -path '${p}'`).join(" ");
  const gone = await root(`cd ${u} && find . -mindepth 1 -cnewer /tmp/kw-stamp -type c ${excl} | sort`);
  writeFileSync(outGone, gone.stdout);
  const tar = await vm.exec(
    "bash",
    ["-c", `cd ${u} && find . -mindepth 1 -cnewer /tmp/kw-stamp ! -type c ${excl} | sort > /tmp/kw-list &&
     tar -cf - --no-recursion --numeric-owner -T /tmp/kw-list`],
    { user: "root", encoding: "buffer" },
  );
  if (tar.exitCode !== 0) throw new Error("tar failed: " + Buffer.from(tar.stderr).toString());
  writeFileSync(outTar, tar.stdout);
  console.error(`bake: ${outTar} (${(tar.stdout.length / 1048576).toFixed(1)} MiB), ${gone.stdout.split("\n").filter(Boolean).length} whiteouts`);
  code = 0;
} catch (e) {
  console.error("bake:", e instanceof Error ? e.message : e);
} finally {
  await shutdown(vm);
  process.exit(code);
}
