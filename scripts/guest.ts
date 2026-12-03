// Helpers shared by the scripts that boot the image on unkernel (Node).
import type { ExecResult, KernelHandle } from "unkernel/node";

/** Powers the guest off and waits for it, at most `ms`; then stops it. */
export async function shutdown(vm: KernelHandle, ms = 20000): Promise<void> {
  vm.write("sudo poweroff\n");
  const e = await Promise.race([vm.exited, new Promise<"timeout">((r) => setTimeout(() => r("timeout"), ms))]);
  if (e === "timeout") vm.stop();
}

export type Check = (r: ExecResult) => boolean;

/**
 * Runs titled checks as `bash -lc` (a login shell, so that ROS's environment
 * is set), prints their output and timing, and collects the failed titles.
 */
export function checker(vm: KernelHandle) {
  const failures: string[] = [];
  const sh = async (title: string, cmd: string, check: Check = (r) => r.exitCode === 0) => {
    const t = Date.now();
    process.stdout.write(`\n=== ${title}\n`);
    const r = await vm.exec("bash", ["-lc", cmd]);
    process.stdout.write(r.stdout);
    if (r.stderr) process.stdout.write(r.stderr);
    const ok = check(r);
    if (!ok) failures.push(title);
    process.stdout.write(`--- ${ok ? "ok" : "FAILED"} (exit ${r.exitCode}) in ${((Date.now() - t) / 1000).toFixed(1)} s\n`);
    return r;
  };
  return { sh, failures };
}

/** Ends a check script: syncs the disks, powers off, prints the result and exits. */
export async function finish(vm: KernelHandle, failures: string[], t0: number): Promise<never> {
  await vm.sync();
  await shutdown(vm);
  console.log(`\ntotal ${((Date.now() - t0) / 1000).toFixed(1)} s; ${failures.length ? "FAILED: " + failures.join(", ") : "all checks passed"}`);
  process.exit(failures.length ? 1 : 0);
}
