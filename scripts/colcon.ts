// Checks that a ROS 2 workspace builds inside the guest: creates a C++
// (ament_cmake) and a Python (ament_python) package with `ros2 pkg create`,
// runs `colcon build`, and runs the built nodes. The build tools come with
// ros:lyrical-ros-base; were any missing, apt-get would install them (onto
// the data disk, when there is one). Exits non-zero when a check fails.
// DISTRO, DATA, MEM, CPUS, WASI_LLVM (0 to disable WASI clang++) as in smoke.ts.
import { createKernel, directBackend, nodeFs, openDisk, serveWasiPrograms } from "unkernel/node";
import { existsSync } from "node:fs";
import { availableParallelism } from "node:os";
import { checker, finish } from "./guest.ts";

const distro = process.env.DISTRO ?? "out/ros2-lyrical-arm64.ext4";
const data = process.env.DATA ?? "out/data.img";
if (!existsSync(distro)) throw new Error(`no ${distro}: run ./build.sh`);
if (data !== "none" && !existsSync(data)) throw new Error(`no ${data}`);

const cpus = Number(process.env.CPUS ?? Math.min(4, availableParallelism()));
const useWasiLlvm = process.env.WASI_LLVM !== "0";
const hostWasiLlvm = useWasiLlvm && existsSync("build/wasi-llvm/libexec/llvm-driver");

const t0 = Date.now();
const vm = await createKernel({
  distro,
  disks: data === "none" ? [] : [await openDisk(data)],
  net: directBackend(),
  memoryMiB: Number(process.env.MEM ?? 3072),
  cpus,
  ...(hostWasiLlvm ? { mounts: { "/mnt/wasi-llvm": { fs: nodeFs("build/wasi-llvm"), readOnly: true } } } : {}),
});
const wasiServer = useWasiLlvm && vm.vsock ? serveWasiPrograms(vm.vsock) : undefined;
const { sh, failures } = checker(vm);

const tools = "build-essential cmake python3-colcon-common-extensions";
const wasiDir = hostWasiLlvm ? "/mnt/wasi-llvm" : "/usr/local/wasi-llvm";
const cmakeCompilerArgs = useWasiLlvm
  ? `$( [ -x ${wasiDir}/bin/clang++ ] && echo "--cmake-args -DCMAKE_C_COMPILER=${wasiDir}/bin/clang -DCMAKE_CXX_COMPILER=${wasiDir}/bin/clang++ -DCMAKE_AR=${wasiDir}/bin/llvm-ar -DCMAKE_RANLIB=${wasiDir}/bin/llvm-ranlib" )`
  : "";
try {
  await sh("tools present", `for c in colcon cmake g++ make; do printf '%s: ' $c; command -v $c || echo missing; done; df -h / | tail -1; nproc`, () => true);
  await sh(
    "build tools installed",
    `set -o pipefail; dpkg -s ${tools} >/dev/null 2>&1 && echo already installed || ` +
      `{ sudo apt-get update -q && sudo apt-get install -y -q --no-install-recommends ${tools}; } 2>&1 | tail -5; ` +
      `dpkg -s ${tools} >/dev/null && g++ --version | head -1 && cmake --version | head -1 && colcon version-check 2>/dev/null | head -3; true`,
    (r) => r.exitCode === 0 && /g\+\+/.test(r.stdout),
  );
  await sh(
    "ros2 pkg create (ament_cmake + ament_python)",
    "set -e; rm -rf ~/ws; mkdir -p ~/ws/src; cd ~/ws/src; " +
      "ros2 pkg create --build-type ament_cmake --dependencies rclcpp std_msgs --node-name hello_cpp hello_cpp >/dev/null; " +
      "ros2 pkg create --build-type ament_python --dependencies rclpy std_msgs --node-name hello_py hello_py >/dev/null; " +
      "find . -type f | sort",
  );
  await sh(
    "colcon build",
    `cd ~/ws && time colcon build --event-handlers console_direct+ --executor parallel ${cmakeCompilerArgs} 2>&1 | tail -40; test -x install/hello_cpp/lib/hello_cpp/hello_cpp`,
  );
  await sh(
    "run built nodes",
    "cd ~/ws && . install/setup.bash && ros2 pkg list | grep hello_; " +
      "./install/hello_cpp/lib/hello_cpp/hello_cpp && timeout 30 ros2 run hello_py hello_py",
    (r) => /hello world hello_cpp/.test(r.stdout) && /Hi from hello_py/.test(r.stdout),
  );
} catch (e) {
  failures.push(String(e));
} finally {
  wasiServer?.close();
  await finish(vm, failures, t0);
}
