// Runs every Quill example in the lessons two ways, in the browser engine (Pyodide + qir.js)
// and natively with `quill run`, and reports any difference.
//
//   PYODIDE_DIR=.../node_modules/pyodide QUILL=~/quill node tools/check-lessons.js [lesson.html ...]
//   Without PYODIDE_DIR it checks natively only (every example compiled and run with `quill run`).
//
// Block attributes the checker understands:
//   data-run                  a program to run
//   data-module="x.ql"        a file every program on the page can bring
//   data-stdin="a\nb"         input for the program
//   data-expect="error"       must fail to compile;  data-expect="crash": must exit non-zero
//   data-browser-only         skip the native comparison (e.g. output differs by design)
//   data-expect="timeout"     an infinite loop on purpose: not run at all
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const { makePipeline } = require("./pipeline.js");

const ROOT = path.join(__dirname, "..");
const QUILL = process.env.QUILL || path.join(os.homedir(), "quill");
const decode = s => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");

function blocks(html) {
  const out = [];
  const re = /<textarea([^>]*)>([\s\S]*?)<\/textarea>/g;
  let m;
  while ((m = re.exec(html))) {
    const attrs = m[1];
    if (!/class="code"/.test(attrs)) continue;
    const lang = (/data-lang="([^"]*)"/.exec(attrs) || [])[1] || "quill";
    if (lang !== "quill") continue;
    const get = n => { const a = new RegExp(`${n}="([^"]*)"`).exec(attrs); return a ? decode(a[1]) : undefined; };
    const line = html.slice(0, m.index).split("\n").length;
    out.push({
      code: decode(m[2]).replace(/^\n/, "").replace(/\s+$/, "") + "\n",
      run: /\sdata-run\b/.test(attrs), module: get("data-module"), stdin: get("data-stdin"),
      expect: get("data-expect"), browserOnly: /data-browser-only/.test(attrs), line,
    });
  }
  return out;
}

function native(files, stdin) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lq-"));
  for (const [n, t] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, n)), { recursive: true });
    fs.writeFileSync(path.join(dir, n), t);
  }
  const r = spawnSync("python3", [path.join(QUILL, "quill.py"), "run", path.join(dir, "main.ql")],
    { input: stdin || "", timeout: 60000, encoding: "utf8" });
  fs.rmSync(dir, { recursive: true, force: true });
  return { out: (r.stdout || "") + (r.stderr || ""), code: r.status, timedOut: !!r.error };
}

(async () => {
  const nativeOnly = !process.env.PYODIDE_DIR;
  if (nativeOnly) console.log("PYODIDE_DIR not set: checking natively only");
  const run = nativeOnly ? (files, stdin) => {
    const n = native(files, stdin);
    if (n.timedOut) return { trap: "timed out", out: n.out, code: null };
    const m = /^\S*?([\w./-]+\.ql):(\d+): error: (.*)/.exec(n.out.trimStart());
    if (n.code === 1 && m) return { error: { line: +m[2], msg: m[3] } };
    return { out: n.out, code: n.code };
  } : await makePipeline();
  const pages = process.argv.slice(2).length ? process.argv.slice(2) : fs.readdirSync(ROOT).filter(f => /^(\d\d|p\d)-.*\.html$/.test(f)).sort();
  let total = 0, bad = 0;
  for (const page of pages) {
    const html = fs.readFileSync(path.join(ROOT, path.basename(page)), "utf8");
    const bs = blocks(html);
    const mods = {};
    for (const b of bs) if (b.module) mods[b.module] = b.code;
    for (const b of bs) {
      if (!b.run || b.expect === "timeout") continue;
      total++;
      const files = { ...mods, "main.ql": b.code };
      const stdin = b.stdin !== undefined ? b.stdin.replace(/\\n/g, "\n") + "\n" : "";
      const r = run(files, stdin);
      const where = `${path.basename(page)}:${b.line}`;
      const fail = msg => { bad++; console.log(`FAIL ${where}: ${msg}`); };
      if (b.expect === "error") {
        if (!r.error) fail("expected a compile error, but it compiled");
        else if (process.env.VERBOSE) console.log(`  ${where}: expected error -> line ${r.error.line}: ${r.error.msg}`);
        continue;
      }
      if (r.error) { fail(`compile error line ${r.error.line}: ${r.error.msg}`); continue; }
      if (r.trap) { if (b.expect !== "crash") fail(`trap: ${r.trap}`); continue; }
      if (b.expect === "crash" && r.code === 0) { fail("expected a non-zero exit"); continue; }
      if (b.expect !== "crash" && r.code !== 0) fail(`exit ${r.code}: ${r.out.slice(-200)}`);
      if (process.env.DUMP) console.log(`--- ${where}\n${r.out}`);
      if (b.browserOnly || nativeOnly) continue;
      const n = native(files, stdin);
      if (n.timedOut) { fail("native run timed out"); continue; }
      if (n.out !== r.out || n.code !== r.code) {
        fail(`native and browser differ (exit ${n.code} vs ${r.code})\n--- native\n${n.out.slice(0, 600)}\n--- browser\n${r.out.slice(0, 600)}`);
      }
    }
  }
  console.log(`${total - bad}/${total} examples OK`);
  process.exitCode = bad ? 1 : 0;
})().catch(e => { console.error(e); process.exit(2); });
