// The browser pipeline, in Node: Pyodide runs quill.py, qir.js runs the IR.
//   PYODIDE_DIR=<node_modules/pyodide> node tools/pipeline.js file.ql [more.ql ...]
// Prints each program's output; with --json, prints {file: {out, code, error}} instead.
const fs = require("fs");
const path = require("path");
const QuillCompiler = require("../assets/engine/compile.js");
const QuillIR = require("../assets/engine/qir.js");

async function makePipeline() {
  const dir = process.env.PYODIDE_DIR;
  const { loadPyodide } = require(path.join(dir, "pyodide.js"));
  const py = await loadPyodide({ indexURL: dir + "/" });
  const bundle = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "assets", "engine", "compiler.json"), "utf8"));
  await QuillCompiler.setup(py, bundle);
  return function run(files, stdin = "") {
    const t0 = Date.now();
    const r = QuillCompiler.compile(files);
    const compileMs = Date.now() - t0;
    if (r.error) return { error: r.error, warnings: r.warnings, compileMs };
    const chunks = [];
    const prog = QuillIR.load(r.ir, { stdin, write: b => chunks.push(Buffer.from(b)) });
    let code, trap = null;
    try { code = prog.run(); } catch (e) { trap = e.message; code = null; }
    return { out: Buffer.concat(chunks).toString("utf8"), code, trap, warnings: r.warnings, compileMs, ir: r.ir };
  };
}
module.exports = { makePipeline };

if (require.main === module) {
  (async () => {
    const args = process.argv.slice(2);
    const json = args[0] === "--json" ? args.shift() : null;
    const run = await makePipeline();
    const results = {};
    for (const f of args) {
      const r = run({ "main.ql": fs.readFileSync(f, "utf8") });
      delete r.ir;
      if (json) results[f] = r;
      else {
        if (r.error) console.log(`${f}:${r.error.line}: error: ${r.error.msg}`);
        else process.stdout.write(r.out + (r.trap ? `\n[trap] ${r.trap}\n` : ""));
        console.error(`[${path.basename(f)}] compile ${r.compileMs} ms, exit ${r.code}`);
      }
    }
    if (json) console.log(JSON.stringify(results));
  })().catch(e => { console.error(e); process.exit(1); });
}
