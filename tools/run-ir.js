// node tools/run-ir.js file.ll [stdin-file]: runs Quill IR with the in-browser engine
const fs = require("fs");
const QuillIR = require("../assets/engine/qir.js");
const ir = fs.readFileSync(process.argv[2], "utf8");
const stdin = process.argv[3] ? fs.readFileSync(process.argv[3]) : new Uint8Array();
const t0 = Date.now();
try {
  const prog = QuillIR.load(ir, { stdin, write: b => process.stdout.write(b) });
  const t1 = Date.now();
  const code = prog.run();
  if (process.env.QIR_TIME) process.stderr.write(`load ${t1 - t0} ms, run ${Date.now() - t1} ms\n`);
  process.exitCode = code;
} catch (e) {
  process.stderr.write(`engine: ${e.message}\n`);
  process.exitCode = 99;
}
