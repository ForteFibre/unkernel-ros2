// Opens the page in Chrome (headless), which boots on load; runs the
// talker -> listener button and checks that the listener heard; runs
// `ros2 run` + `ros2 topic list`; then, with the saved disk, writes a file,
// reloads, and checks that the file is still there, and that a second tab
// starts without the disk. URL defaults to the dev server.
//   node scripts/browser-test.ts [URL]
import { chromium } from "playwright-core";

// What web/src/main.ts exposes on window, for this test.
declare global {
  interface Window { demo: { text(): string; disk: string } }
}

const url = process.argv[2] ?? "http://localhost:5173/";
const browser = await chromium.launch({ channel: "chrome", headless: true });
const context = await browser.newContext({ viewport: { width: 1200, height: 900 } });
const page = await context.newPage();
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
const t0 = Date.now();
const s = () => ((Date.now() - t0) / 1000).toFixed(1) + " s";
let code = 1;
// The page boots on load: wait for the shell's prompt.
const prompt = async () => {
  await page.waitForFunction(() => /\$ $|⇒ $/m.test(window.demo.text().trimEnd() + " "), null, { timeout: 180000 });
  console.log("prompt at", s(), "|", await page.textContent("#status"));
};
try {
  await page.goto(url);
  console.log("crossOriginIsolated:", await page.evaluate(() => crossOriginIsolated));
  await prompt();
  await page.click("#demo");
  await page.waitForFunction(() => (window.demo.text().match(/I heard/g) ?? []).length >= 5, null, { timeout: 120000 });
  const heard = await page.evaluate(() => (window.demo.text().match(/I heard/g) ?? []).length);
  console.log(`listener heard ${heard} messages at`, s());
  // What the page's hint tells people to type: the Python ros2 command.
  await page.waitForFunction(() => /\$ $/.test(window.demo.text().trimEnd() + " "), null, { timeout: 60000 });
  // `ros2 run` takes 10 s or more to start the talker (longer while the
  // image's Python files are still being fetched): wait for it to publish.
  await page.keyboard.type(
    "ros2 run demo_nodes_cpp talker > /tmp/talker.log 2>&1 & until grep -q Publishing /tmp/talker.log; do sleep 1; done; " +
      "ros2 topic list --no-daemon --spin-time 5; pkill -f demo_nodes_cpp/talker\n",
  );
  const t1 = Date.now();
  await page.waitForFunction(() => /^\/chatter$/m.test(window.demo.text()), null, { timeout: 120000 });
  console.log(`ros2 run + ros2 topic list showed /chatter after ${((Date.now() - t1) / 1000).toFixed(1)} s`);
  await page.screenshot({ path: "build/browser.png" });

  const disk = await page.evaluate(() => window.demo.disk);
  console.log("saved disk:", disk);
  if (disk !== "none") {
    const mark = `persist-${Date.now()}`;
    await page.waitForFunction(() => /\$ $/.test(window.demo.text().trimEnd() + " "), null, { timeout: 60000 });
    await page.keyboard.type(`echo ${mark} > ~/persist-check.txt && sync && echo written\n`);
    await page.waitForFunction(() => /^written$/m.test(window.demo.text()), null, { timeout: 30000 });
    // The page flushes the disk every 10 s; a reload ends the kernel without a shutdown.
    await page.waitForTimeout(12000);
    await page.reload();
    await prompt();
    await page.keyboard.type("cat ~/persist-check.txt\n");
    await page.waitForFunction((m) => new RegExp(`^${m}$`, "m").test(window.demo.text()), mark, { timeout: 30000 });
    console.log("after a reload the file is still there, at", s());
    const other = await context.newPage();
    await other.goto(url);
    await other.waitForFunction(() => /another tab/.test(document.getElementById("status")?.textContent ?? ""), null, { timeout: 60000 });
    console.log("a second tab:", await other.textContent("#status"));
    await other.close();
    // Reset disk: confirm, the page erases the disk and reloads; the file is gone.
    page.once("dialog", (d) => void d.accept());
    await Promise.all([page.waitForEvent("load", { timeout: 60000 }), page.click("#reset")]);
    await prompt();
    await page.keyboard.type("cat ~/persist-check.txt || echo gone-after-reset\n");
    await page.waitForFunction(() => /^gone-after-reset$/m.test(window.demo.text()), null, { timeout: 30000 });
    console.log("after Reset disk the file is gone, at", s());
  }
  code = 0;
} catch (e) {
  console.log("FAILED:", (e instanceof Error ? e.message : String(e)).split("\n")[0]);
  console.log(await page.evaluate(() => window.demo?.text().split("\n").filter(Boolean).slice(-15).join("\n")).catch(() => ""));
  await page.screenshot({ path: "build/browser.png" }).catch(() => {});
} finally {
  if (errors.length) console.log("page errors:\n  " + errors.slice(0, 10).join("\n  "));
  await browser.close();
  process.exit(code);
}
