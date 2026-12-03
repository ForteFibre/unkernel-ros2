import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { checkSupport, createKernel, type KernelHandle } from "unkernel/web";

declare global {
  // For scripts/browser-test.ts: the terminal's text.
  interface Window { demo: { text(): string } }
}

// The distro image: the build's VITE_IMAGE_URL (scripts/publish.sh), else the
// dev server's copy of out/ (vite.config.ts); ?image=URL in dev builds only,
// so that the public page never boots an image someone else names.
const params = new URLSearchParams(location.search);
const IMAGE =
  (import.meta.env.DEV && params.get("image")) ||
  import.meta.env.VITE_IMAGE_URL ||
  "/images/ros2-lyrical-arm64.erofs";
// Guest memory: ?mem=MiB, else the SDK's choice for this device (autoMemoryMiB()).
const MEM = params.has("mem") ? Number(params.get("mem")) : undefined;

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const status = (s: string) => { $("status").textContent = s; };
const bootButton = $<HTMLButtonElement>("boot");
const demoButton = $<HTMLButtonElement>("demo");

const term = new Terminal({ fontSize: 14, convertEol: false, cursorBlink: true, scrollback: 5000 });
const fit = new FitAddon();
term.loadAddon(fit);
term.open($("term"));
fit.fit();
term.writeln("Press Boot. The first boot downloads the kernel (about 10 MB) and reads the image lazily.\r\n");

let vm: KernelHandle | null = null;
window.demo = {
  text: () => {
    const b = term.buffer.active;
    let s = "";
    for (let i = 0; i < b.length; i++) s += (b.getLine(i)?.translateToString(true) ?? "") + "\n";
    return s;
  },
};

async function boot() {
  bootButton.disabled = true;
  const support = await checkSupport();
  if (!support.ok) {
    status("This browser cannot run unkernel: " + support.problems.join("; "));
    bootButton.disabled = false;
    return;
  }
  const t0 = performance.now();
  status("Starting…");
  let k: KernelHandle;
  try {
    k = await createKernel({
      distro: IMAGE,
      ...(MEM ? { memoryMiB: MEM } : {}),
      worker: crossOriginIsolated,
      onProgress(p) {
        if (p.stage === "download" && p.total) status(`Downloading the ${p.what}: ${(100 * p.loaded / p.total).toFixed(0)} %`);
        else status(`Booting (${p.stage})…`);
      },
    });
  } catch (e) {
    status("Boot failed: " + (e instanceof Error ? e.message : String(e)));
    bootButton.disabled = false;
    return;
  }
  vm = k;
  let first = true;
  k.onOutput((bytes) => {
    if (first) { first = false; status(`Running (kernel up in ${((performance.now() - t0) / 1000).toFixed(1)} s)`); }
    term.write(bytes);
  });
  term.onData((d) => k.write(d));
  const resize = () => { fit.fit(); k.resize(term.cols, term.rows); };
  term.onResize(() => k.resize(term.cols, term.rows));
  addEventListener("resize", resize);
  resize();
  term.focus();
  demoButton.disabled = false;
  k.exited.then((e) => { status(`Stopped (${e.kind ?? "exit"} ${e.code ?? ""})`); demoButton.disabled = true; });
}

bootButton.onclick = boot;
demoButton.onclick = () => {
  // The C++ binaries directly: they start in about a second, where the
  // Python ros2 command takes about ten on one emulated CPU.
  const d = "/opt/ros/lyrical/lib/demo_nodes_cpp";
  vm?.write(`${d}/listener & sleep 2; timeout 10 ${d}/talker; sleep 1; kill %1\n`);
  term.focus();
};
