// The page: web/ (Vite). In development the distro image is served from
// ../out at /images/ with Range support, and every page gets the COOP/COEP
// headers that make it cross-origin isolated (the kernel then runs in a Web
// Worker). The production site gets the same headers from public/_headers
// (Cloudflare Pages); the image comes from R2 (VITE_IMAGE_URL).
import { createReadStream, statSync, type Stats } from "node:fs";
import { resolve } from "node:path";
import { defineConfig, type Plugin } from "vite";

// NO_ISOLATION=1: serve without them, to test the page's inline kernel.
const isolation: Record<string, string> = process.env.NO_ISOLATION ? {} : {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
};

// Bytes served per file, for measuring what a session reads of the image.
const served = new Map<string, { requests: number; bytes: number }>();

// The service worker (src/sw.ts) at /sw.js, so that its scope is the site:
// in development transformed on request, in the build an entry of that name.
function serviceWorker(): Plugin {
  return {
    name: "sw",
    configureServer(server) {
      server.middlewares.use("/sw.js", async (_req, res, next) => {
        try {
          const r = await server.transformRequest("/src/sw.ts");
          if (!r) return next();
          res.setHeader("Content-Type", "text/javascript");
          res.end(r.code);
        } catch (e) { next(e); }
      });
    },
  };
}

function images(): Plugin {
  const dir = resolve(import.meta.dirname, "../out");
  return {
    name: "images",
    configureServer(server) {
      server.middlewares.use("/images/stats", (req, res) => {
        res.setHeader("Content-Type", "application/json");
        if (req.url?.includes("reset")) served.clear();
        res.end(JSON.stringify(Object.fromEntries(served)));
      });
      server.middlewares.use("/images/", (req, res, next) => {
        const name = decodeURIComponent((req.url ?? "").split("?")[0]).replace(/^\/+/, "");
        if (!/^[\w.-]+$/.test(name)) return next();
        let st: Stats;
        try { st = statSync(resolve(dir, name)); } catch { return next(); }
        res.setHeader("Accept-Ranges", "bytes");
        // CORS only, as R2 sends it (no Cross-Origin-Resource-Policy).
        res.setHeader("Access-Control-Allow-Origin", "*");
        res.setHeader("Access-Control-Expose-Headers", "Content-Length, Content-Range, Accept-Ranges, ETag");
        // As scripts/publish.sh uploads it: immutable, with a strong validator.
        res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
        res.setHeader("ETag", `"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`);
        res.setHeader("Last-Modified", st.mtime.toUTCString());
        let start = 0, end = st.size - 1;
        const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? "");
        if (m) {
          if (m[1]) { start = Number(m[1]); if (m[2]) end = Math.min(end, Number(m[2])); }
          else start = st.size - Number(m[2]);
          res.statusCode = 206;
          res.setHeader("Content-Range", `bytes ${start}-${end}/${st.size}`);
        }
        res.setHeader("Content-Length", end - start + 1);
        if (req.method === "HEAD") return res.end();
        const s = served.get(name) ?? { requests: 0, bytes: 0 };
        s.requests++; s.bytes += end - start + 1;
        served.set(name, s);
        createReadStream(resolve(dir, name), { start, end }).pipe(res);
      });
    },
  };
}

export default defineConfig({
  root: import.meta.dirname,
  plugins: [images(), serviceWorker()],
  server: { headers: isolation },
  preview: { headers: isolation },
  // unkernel loads unkernel.wasm and its worker relative to its module.
  optimizeDeps: { exclude: ["unkernel"] },
  worker: { format: "es" },
  build: {
    target: "esnext", outDir: "dist", emptyOutDir: true, chunkSizeWarningLimit: 2000,
    rollupOptions: {
      input: {
        main: resolve(import.meta.dirname, "index.html"),
        licenses: resolve(import.meta.dirname, "licenses.html"),
        sw: resolve(import.meta.dirname, "src/sw.ts"),
      },
      output: { entryFileNames: (c) => (c.name === "sw" ? "sw.js" : "assets/[name]-[hash].js") },
    },
  },
});
