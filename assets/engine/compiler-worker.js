/* The compiler worker (a module worker): loads Pyodide and quill.py once, then turns Quill source into LLVM IR.
   in:  { id, files }                  out: { id, ir, warnings } | { id, error, warnings }
   out (once, at start): { ready: true, rev } or { failed: message }                         */
const PYODIDE = "https://cdn.jsdelivr.net/pyodide/v314.0.8/full/";

const ready = (async () => {
  const [{ loadPyodide }, , bundle] = await Promise.all([
    import(PYODIDE + "pyodide.mjs"),
    import("./compile.js"),               // a classic script: it sets globalThis.QuillCompiler
    fetch(new URL("compiler.json", import.meta.url)).then(r => { if (!r.ok) throw new Error("compiler.json: HTTP " + r.status); return r.json(); }),
  ]);
  const py = await loadPyodide({ indexURL: PYODIDE, stdout: () => {}, stderr: () => {} });
  return globalThis.QuillCompiler.setup(py, bundle);
})();

ready.then(rev => postMessage({ ready: true, rev }), e => postMessage({ failed: String(e && e.message || e) }));

onmessage = async e => {
  const { id, files } = e.data;
  try {
    await ready;
    postMessage({ id, ...globalThis.QuillCompiler.compile(files) });
  } catch (err) {
    postMessage({ id, failed: String(err && err.message || err) });
  }
};
