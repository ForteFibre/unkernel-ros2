// Boots out/ros2-lyrical-arm64.ext4 on unkernel (Node), installs demo_nodes_cpp onto
// the persistent data disk (first run only), and checks that ROS 2 works:
// C++ talker -> listener with ROS_AUTOMATIC_DISCOVERY_RANGE at Lyrical's
// default (SUBNET) and at LOCALHOST, and `ros2 topic list` (rclpy + discovery) while a talker runs.
// Exits non-zero when a check fails.
import { createKernel, directBackend, openDisk } from "unkernel/node";
import { existsSync } from "node:fs";

// DISTRO: an image file or an http(s) URL (default out/ros2-lyrical-arm64.ext4).
// DATA: the data disk (default out/data.img; "none": the root's changes stay in memory).
const distro = process.env.DISTRO ?? "out/ros2-lyrical-arm64.ext4";
const data = process.env.DATA ?? "out/data.img";
if (!/^https?:/.test(distro) && !existsSync(distro)) throw new Error(`no ${distro}: run ./build.sh`);
if (data !== "none" && !existsSync(data)) throw new Error(`no ${data}: run scripts/run.sh --timeout 60 --input '{8}poweroff\\n' once`);

const t0 = Date.now();
const vm = await createKernel({
  distro,
  disks: data === "none" ? [] : [await openDisk(data)],
  net: directBackend(),
  memoryMiB: Number(process.env.MEM ?? 3072),
});

const failures = [];
const sh = async (title, cmd, check = (r) => r.exitCode === 0) => {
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
const received = (r) => Number(/received=(\d+)/.exec(r.stdout)?.[1] ?? 0) > 0;
const pubsub = (env) =>
  `${env} d=/opt/ros/lyrical/lib/demo_nodes_cpp; ` +
  "timeout 60 $d/listener > /tmp/listener.log 2>&1 & " +
  "sleep 2; timeout 12 $d/talker > /tmp/talker.log 2>&1; sleep 2; kill %1 2>/dev/null; wait; " +
  "head -n 3 /tmp/talker.log; echo '--- listener:'; head -n 3 /tmp/listener.log; " +
  "echo sent=$(grep -c Publishing /tmp/talker.log) received=$(grep -c 'I heard' /tmp/listener.log)";

try {
  await sh("system", "uname -m; . /etc/os-release; echo $PRETTY_NAME; nproc; free -m | head -2; mount | grep -E ' /dev/shm | /data '; echo ROS_DISTRO=$ROS_DISTRO ROS_AUTOMATIC_DISCOVERY_RANGE=$ROS_AUTOMATIC_DISCOVERY_RANGE");
  await sh(
    "demo_nodes_cpp installed (baked into the image, else apt-get on the data disk)",
    "set -o pipefail; dpkg -s ros-lyrical-demo-nodes-cpp >/dev/null 2>&1 && echo already installed || " +
      "{ sudo apt-get update -q && sudo apt-get install -y -q ros-lyrical-demo-nodes-cpp; } 2>&1 | tail -5; " +
      "dpkg -s ros-lyrical-demo-nodes-cpp | grep -q '^Status: install ok installed'",
  );
  await sh("talker -> listener (C++, discovery range default SUBNET)", pubsub(""), received);
  await sh("talker -> listener (C++, discovery range LOCALHOST)", pubsub("export ROS_AUTOMATIC_DISCOVERY_RANGE=LOCALHOST;"), received);
  if (process.env.CLI !== "0") {
    await sh(
      "ros2 topic list (rclpy, daemon) while a talker runs",
      "timeout 120 /opt/ros/lyrical/lib/demo_nodes_cpp/talker > /dev/null 2>&1 & sleep 3; " +
        "time ros2 topic list --no-daemon; time ros2 topic list; ros2 daemon stop >/dev/null 2>&1; kill %1; wait",
      (r) => r.stdout.includes("/chatter"),
    );
  }
} catch (e) {
  failures.push(String(e));
} finally {
  await vm.sync();
  vm.write("sudo poweroff\n");
  const e = await Promise.race([vm.exited, new Promise((r) => setTimeout(() => r("timeout"), 20000))]);
  if (e === "timeout") await vm.stop?.();
  console.log(`\ntotal ${((Date.now() - t0) / 1000).toFixed(1)} s; ${failures.length ? "FAILED: " + failures.join(", ") : "all checks passed"}`);
  process.exit(failures.length ? 1 : 0);
}
