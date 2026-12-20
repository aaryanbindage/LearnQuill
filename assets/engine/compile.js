/*
 * compile.js: runs the real Quill compiler (quill.py) inside Pyodide.
 *
 *   await QuillCompiler.setup(pyodide, bundle)     // bundle = compiler.json
 *   QuillCompiler.compile({ "main.ql": src })     // -> { ir, warnings } or { error: {line, msg, file}, warnings }
 *
 * Shared by the browser worker and the Node test scripts.
 */
(function (root) {
"use strict";

const GLUE = `
import sys, os, io, json, shutil
sys.path.insert(0, "/quill")
sys.setrecursionlimit(4000)
import quill

def _quill_compile(files_json):
    files = json.loads(files_json)
    shutil.rmtree("/work", ignore_errors=True)
    os.makedirs("/work")
    for name, text in files.items():
        path = os.path.join("/work", name)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8") as f:
            f.write(text)
    err = io.StringIO()
    old = sys.stderr
    sys.stderr = err
    try:
        ir = quill.compile_file("/work/main.ql")
        return json.dumps({"ir": ir, "warnings": err.getvalue()})
    except quill.CompileError as e:
        f = e.file or "/work/main.ql"
        f = f[len("/work/"):] if f.startswith("/work/") else os.path.basename(f) if f.startswith("/quill/") else f
        return json.dumps({"error": {"line": e.line, "msg": e.msg, "file": f}, "warnings": err.getvalue()})
    except RecursionError:
        return json.dumps({"error": {"line": 0, "msg": "this program is nested too deeply for the in-browser compiler", "file": "main.ql"}})
    except SystemExit as e:
        return json.dumps({"error": {"line": 0, "msg": (err.getvalue().strip() or "the compiler stopped (exit %s)" % e.code), "file": "main.ql"}})
    finally:
        sys.stderr = old
`;

let py = null;
let fn = null;

async function setup(pyodide, bundle) {
  py = pyodide;
  const FS = py.FS;
  const mk = p => { try { FS.mkdirTree(p); } catch (_) { /* exists */ } };
  mk("/quill/std");
  for (const [name, text] of Object.entries(bundle.files)) FS.writeFile("/quill/" + name, text);
  py.runPython(GLUE);
  fn = py.globals.get("_quill_compile");
  return bundle.rev;
}

function compile(files) {
  if (!fn) throw new Error("compiler not loaded");
  if (typeof files === "string") files = { "main.ql": files };
  return JSON.parse(fn(JSON.stringify(files)));
}

const QuillCompiler = { setup, compile, GLUE };
if (typeof module === "object" && module.exports) module.exports = QuillCompiler;
root.QuillCompiler = QuillCompiler;
})(typeof globalThis !== "undefined" ? globalThis : this);
