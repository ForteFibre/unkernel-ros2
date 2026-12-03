import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { checkSupport, createKernel } from "unkernel/web";

// The distro image: the build's VITE_IMAGE_URL (scripts/publish.sh), else the
// dev server's copy of out/ (vite.config.mjs); ?image=URL in dev builds only,
// so that the public page never boots an image someone else names.
const params = new URLSearchParams(location.search);
const IMAGE =
  (import.meta.env.DEV && params.get("image")) ||
  import.meta.env.VITE_IMAGE_URL ||
  "/images/ros2-lyrical-arm64.erofs";
// Guest memory: ?mem=MiB, else the SDK's choice for this device (autoMemoryMiB()).
const MEM = params.has("mem") ? Number(params.get("mem")) : undefined;

const $ = (id) => document.getElementById(id);
const status = (s) => ($("status").textContent = s);

const term = new Terminal({ fontSize: 14, convertEol: false, cursorBlink: true, scrollback: 5000 });
const fit = new FitAddon();
term.loadAddon(fit);
term.open($("term"));
fit.fit();
term.writeln("Press Boot. The first boot downloads the kernel (about 10 MB) and reads the image lazily.\r\n");

let vm = null;
// For scripts/browser-test.mjs: the terminal's text.
window.demo = {
  text: () => { const b = term.buffer.active; let s = ""; for (let i = 0; i < b.length; i++) s += b.getLine(i).translateToString(true) + "\n"; return s; },
};

async function boot() {
  $("boot").disabled = true;
  const support = await checkSupport();
  if (!support.ok) {
    status("This browser cannot run unkernel: " + support.problems.join("; "));
    $("boot").disabled = false;
    return;
  }
  const t0 = performance.now();
  status("Starting…");
  try {
    vm = await createKernel({
      distro: IMAGE,
      ...(MEM ? { memoryMiB: MEM } : {}),
      worker: crossOriginIsolated,
      onProgress(p) {
        if (p.stage === "download" && p.total) status(`Downloading the ${p.what}: ${(100 * p.loaded / p.total).toFixed(0)} %`);
        else status(`Booting (${p.stage})…`);
      },
    });
  } catch (e) {
    status("Boot failed: " + (e?.message ?? e));
    $("boot").disabled = false;
    return;
  }
  let first = true;
  vm.onOutput((bytes) => {
    if (first) { first = false; status(`Running (kernel up in ${((performance.now() - t0) / 1000).toFixed(1)} s)`); }
    term.write(bytes);
  });
  term.onData((d) => vm.write(d));
  const resize = () => { fit.fit(); vm.resize(term.cols, term.rows); };
  term.onResize(() => vm.resize(term.cols, term.rows));
  addEventListener("resize", resize);
  resize();
  term.focus();
  $("demo").disabled = false;
  vm.exited.then((e) => { status(`Stopped (${e.kind ?? "exit"} ${e.code ?? ""})`); $("demo").disabled = true; });
}

$("boot").onclick = boot;
$("demo").onclick = () => {
  // The C++ binaries directly: they start in about a second, where the
  // Python ros2 command takes about ten on one emulated CPU.
  const d = "/opt/ros/lyrical/lib/demo_nodes_cpp";
  vm.write(`${d}/listener & sleep 2; timeout 10 ${d}/talker; sleep 1; kill %1\n`);
  term.focus();
};
