import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { checkSupport, createKernel, resetDataDisk, serveWasiPrograms, type DiskSpec, type KernelHandle } from "unkernel/web";

declare global {
  // For scripts/browser-test.ts: the terminal's text and the disk in use.
  interface Window { demo: { text(): string; disk: string } }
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
// Guest CPUs: ?cpus=N, else up to 4 when cross-origin isolated (SMP worker).
const CPUS = params.has("cpus")
  ? Number(params.get("cpus"))
  : (crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1);

// The persistent data disk (labelled kwdata, made from the kernel's bundled
// template): the base keeps the root file system's changes on it, in
// /data/distros/ubuntu/, so the home directory and installed packages
// survive a reload. In OPFS when the kernel runs in a worker (several times
// faster), else in IndexedDB. ?persist=0: none, a fresh system every time.
const PERSIST = params.get("persist") !== "0";
const DISK = { name: "ros2-lyrical", backend: crossOriginIsolated ? "opfs" : "idb" } as const;
// Sparse in either store: only written blocks take space.
const DISK_SIZE = 8 * 1024 ** 3;

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const status = (s: string) => { $("status").textContent = s; };
const bootButton = $<HTMLButtonElement>("boot");
const demoButton = $<HTMLButtonElement>("demo");
const buildButton = $<HTMLButtonElement>("build");
const resetButton = $<HTMLButtonElement>("reset");

const term = new Terminal({ fontSize: 14, convertEol: false, cursorBlink: true, scrollback: 5000 });
const fit = new FitAddon();
term.loadAddon(fit);
term.open($("term"));
fit.fit();

let vm: KernelHandle | null = null;
window.demo = {
  text: () => {
    const b = term.buffer.active;
    let s = "";
    for (let i = 0; i < b.length; i++) s += (b.getLine(i)?.translateToString(true) ?? "") + "\n";
    return s;
  },
  disk: "none",
};

/**
 * One tab at a time owns the disk: the SDK leaves that lock to the page.
 * Resolves whether this tab got it; a tab that got it keeps it until it closes.
 */
function lockDisk(): Promise<boolean> {
  if (!navigator.locks) return Promise.resolve(false);
  return new Promise((resolve) => {
    navigator.locks.request(`kwdisk:${DISK.name}`, { ifAvailable: true }, (lock) => {
      resolve(lock !== null);
      return lock ? new Promise<void>(() => {}) : undefined;
    });
  });
}

async function boot() {
  bootButton.disabled = true;
  const support = await checkSupport();
  if (!support.ok) {
    status("This browser cannot run unkernel: " + support.problems.join("; "));
    bootButton.disabled = false;
    return;
  }
  const disks: DiskSpec[] = [];
  let diskNote = "no saved disk (?persist=0)";
  if (PERSIST) {
    if (await lockDisk()) {
      disks.push({ kind: "data", template: "bundled", name: DISK.name, backend: DISK.backend, size: DISK_SIZE });
      diskNote = `changes saved in this browser (${DISK.backend === "opfs" ? "OPFS" : "IndexedDB"})`;
      window.demo.disk = DISK.backend;
      // Ask the browser not to evict the disk under storage pressure.
      void navigator.storage?.persist?.();
    } else {
      diskNote = "the saved disk is open in another tab: this one starts fresh, and its changes are not kept";
    }
  }
  const t0 = performance.now();
  status("Starting…");
  let k: KernelHandle;
  try {
    k = await createKernel({
      distro: IMAGE,
      disks,
      ...(MEM ? { memoryMiB: MEM } : {}),
      cpus: CPUS,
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
  const wasiServer = k.vsock ? serveWasiPrograms(k.vsock) : undefined;
  let first = true;
  k.onOutput((bytes) => {
    if (first) { first = false; status(`Running (kernel up in ${((performance.now() - t0) / 1000).toFixed(1)} s); ${diskNote}`); }
    term.write(bytes);
  });
  term.onData((d) => k.write(d));
  const resize = () => { fit.fit(); k.resize(term.cols, term.rows); };
  term.onResize(() => k.resize(term.cols, term.rows));
  addEventListener("resize", resize);
  resize();
  term.focus();
  demoButton.disabled = false;
  buildButton.disabled = false;
  if (disks.length) {
    resetButton.disabled = false;
    // The guest writes back on its own within about 30 s; flush sooner when
    // the tab is hidden (it may be closed next) and every 10 s meanwhile.
    const flush = () => { void k.sync({ timeout: 5000 }); };
    const timer = setInterval(flush, 10000);
    const onHide = () => { if (document.visibilityState === "hidden") flush(); };
    document.addEventListener("visibilitychange", onHide);
    void k.exited.then(() => { clearInterval(timer); document.removeEventListener("visibilitychange", onHide); });
  }
  void k.exited.then((e) => {
    wasiServer?.close();
    status(`Stopped (${e.kind ?? "exit"} ${e.code ?? ""})`);
    demoButton.disabled = true;
    buildButton.disabled = true;
    bootButton.disabled = false;
    vm = null;
  });
}

bootButton.onclick = boot;
demoButton.onclick = () => {
  // The C++ binaries directly: they start in about a second, where the
  // Python ros2 command takes about ten on one emulated CPU.
  const d = "/opt/ros/lyrical/lib/demo_nodes_cpp";
  vm?.write(`${d}/listener & sleep 2; timeout 10 ${d}/talker; sleep 1; kill %1; wait %1 2>/dev/null\n`);
  term.focus();
};
buildButton.onclick = () => {
  vm?.write("cd ~/ros2_ws && colcon build && source install/setup.bash && ros2 run hello_py hello && ros2 run hello_cpp talker\n");
  term.focus();
};
resetButton.onclick = async () => {
  if (!confirm("Erase the saved disk (your files and installed packages) and start again?")) return;
  resetButton.disabled = true;
  status("Erasing the saved disk…");
  if (vm) { const k = vm; k.stop(); await k.exited; }
  // The worker may take a moment to let go of the OPFS files.
  for (let i = 0; ; i++) {
    try { await resetDataDisk(DISK); break; } catch (e) {
      if (i >= 20) { status("Could not erase the disk: " + (e instanceof Error ? e.message : String(e))); return; }
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  location.reload();
};

/**
 * The service worker (src/sw.ts) keeps the image's chunks on this device.
 * Boot once it controls the page, so that the kernel's reads (from a worker
 * too) go through it; give up waiting after a few seconds and boot anyway.
 * ?cache=0: no local cache (and the chunks kept so far are deleted).
 */
async function imageCache(): Promise<void> {
  if (!("serviceWorker" in navigator)) return;
  if (params.get("cache") === "0") {
    for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister();
    await caches.delete("image-chunks-v1");
    return;
  }
  try {
    await navigator.serviceWorker.register("/sw.js", { type: "module" });
    if (!navigator.serviceWorker.controller) {
      await Promise.race([
        new Promise((r) => navigator.serviceWorker.addEventListener("controllerchange", r, { once: true })),
        new Promise((r) => setTimeout(r, 5000)),
      ]);
    }
    // Chunks of other images (an earlier version) are dead weight.
    const image = new URL(IMAGE, location.href).href;
    const cache = await caches.open("image-chunks-v1");
    for (const k of await cache.keys()) if (!k.url.startsWith(image + "?")) void cache.delete(k);
  } catch (e) {
    console.warn("image cache:", e);
  }
}

// Boot on load.
void imageCache().then(boot);
