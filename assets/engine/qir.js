/*
 * qir.js: runs the LLVM IR that the Quill compiler emits, in JavaScript.
 *
 * Learn Quill compiles programs with the real compiler (quill.py, in Pyodide). Instead of
 * clang, this file is the back end: it parses the IR, lays out globals in a byte-addressed
 * memory, translates each function to a JavaScript function, and supplies the slice of
 * libc the Quill runtime calls (printf, malloc, strlen, libm, ...).
 *
 * 64-bit integers use a hybrid representation: a JavaScript number while the value fits in
 * ±(2^53 - 1), which is almost always and fast, and a BigInt outside that range. Every value
 * has exactly one form (the "canonical" one), so === and < keep working, and every operation
 * has a fast exact path for numbers and a BigInt path that wraps exactly like the native
 * program. Narrower integers, pointers and floats are plain numbers.
 *
 *   const prog = QuillIR.load(irText, { stdin: "...", write: bytes => ..., })
 *   const code = prog.run()          // the exit code; output went to write()
 *
 * Works in browsers (window or worker) and in Node.
 */
(function (root) {
"use strict";

// ───────────────────────── tokens ─────────────────────────

const PUNCT = new Set(["(", ")", "[", "]", "{", "}", ",", "=", "*", "<", ">", "!", "#"]);

function tokenize(line) {
  const t = [];
  let i = 0;
  const n = line.length;
  while (i < n) {
    const c = line[i];
    if (c === " " || c === "\t") { i++; continue; }
    if (c === ";") break;                                     // comment
    if ((c === "%" || c === "@") && line[i + 1] === '"') {    // quoted name
      let j = i + 2;
      while (j < n && line[j] !== '"') j++;
      t.push(c + line.slice(i + 2, j));
      i = j + 1;
      continue;
    }
    if (c === "c" && line[i + 1] === '"') {                    // c"..." byte string
      let j = i + 2;
      while (j < n && line[j] !== '"') j++;
      t.push({ bytes: line.slice(i + 2, j) });
      i = j + 1;
      continue;
    }
    if (c === '"') {                                           // plain string (attributes)
      let j = i + 1;
      while (j < n && line[j] !== '"') j++;
      t.push({ str: line.slice(i + 1, j) });
      i = j + 1;
      continue;
    }
    if (c === "." && line.startsWith("...", i)) { t.push("..."); i += 3; continue; }
    if (PUNCT.has(c)) { t.push(c); i++; continue; }
    let j = i;
    while (j < n && !PUNCT.has(line[j]) && line[j] !== " " && line[j] !== "\t" && line[j] !== ";") j++;
    t.push(line.slice(i, j));
    i = j;
  }
  return t;
}

class Cursor {
  constructor(toks) { this.t = toks; this.i = 0; }
  peek(k = 0) { return this.t[this.i + k]; }
  next() { return this.t[this.i++]; }
  eat(s) { if (this.t[this.i] === s) { this.i++; return true; } return false; }
  expect(s) { const v = this.next(); if (v !== s) throw new Error(`IR: expected ${s}, got ${JSON.stringify(v)}`); return v; }
  done() { return this.i >= this.t.length; }
}

// ───────────────────────── types ─────────────────────────

const PRIM = { void: 1, i1: 1, i8: 1, i16: 1, i32: 1, i64: 1, float: 1, double: 1, ptr: 1, label: 1, half: 1 };

function parseType(c, named) {
  let tok = c.next();
  let ty;
  if (tok === "[") {
    const n = parseInt(c.next(), 10);
    c.expect("x");
    const el = parseType(c, named);
    c.expect("]");
    ty = { k: "arr", n, el };
  } else if (tok === "{" || (tok === "<" && c.peek() === "{")) {
    const packed = tok === "<";
    if (packed) c.next();
    const fields = [];
    if (!c.eat("}")) {
      do { fields.push(parseType(c, named)); } while (c.eat(","));
      c.expect("}");
    }
    if (packed) c.expect(">");
    ty = { k: "struct", fields, packed };
  } else if (typeof tok === "string" && tok[0] === "%") {
    ty = { k: "named", name: tok.slice(1), named };
  } else if (PRIM[tok]) {
    ty = { k: tok };
  } else {
    throw new Error(`IR: unknown type ${JSON.stringify(tok)}`);
  }
  if (c.peek() === "(") {             // a function type: RET (ARGS)
    c.next();
    const params = [];
    let va = false;
    if (!c.eat(")")) {
      do {
        if (c.eat("...")) { va = true; break; }
        params.push(parseType(c, named));
      } while (c.eat(","));
      c.expect(")");
    }
    ty = { k: "fn", ret: ty, params, va };
  }
  while (c.peek() === "*") { c.next(); ty = { k: "ptr" }; }
  return ty;
}

function resolve(ty) {
  while (ty.k === "named") {
    const r = ty.named[ty.name];
    if (!r) throw new Error(`IR: unknown named type %${ty.name}`);
    ty = r;
  }
  return ty;
}

const layoutCache = new WeakMap();
function layout(ty) {
  ty = resolve(ty);
  let L = layoutCache.get(ty);
  if (L) return L;
  switch (ty.k) {
    case "i1": case "i8": L = { size: 1, align: 1 }; break;
    case "i16": case "half": L = { size: 2, align: 2 }; break;
    case "i32": case "float": L = { size: 4, align: 4 }; break;
    case "i64": case "double": case "ptr": L = { size: 8, align: 8 }; break;
    case "arr": { const e = layout(ty.el); L = { size: e.size * ty.n, align: e.align }; break; }
    case "struct": {
      let off = 0, align = 1;
      const offsets = [];
      for (const f of ty.fields) {
        const fl = layout(f);
        if (!ty.packed) off = (off + fl.align - 1) & ~(fl.align - 1);
        offsets.push(off);
        off += fl.size;
        if (!ty.packed) align = Math.max(align, fl.align);
      }
      off = (off + align - 1) & ~(align - 1);
      L = { size: off, align, offsets };
      break;
    }
    default: throw new Error(`IR: no layout for ${ty.k}`);
  }
  layoutCache.set(ty, L);
  return L;
}

const isBig = ty => resolve(ty).k === "i64";
const INT_BITS = { i1: 1, i8: 8, i16: 16, i32: 32, i64: 64 };

// ───────────────────────── values ─────────────────────────
// A parsed operand is one of:
//   { v: "local", name }   { v: "global", name }   { v: "int", big }   { v: "float", num }
//   { v: "null" }  { v: "undef" }  { v: "zero" }  { v: "bytes", data }
//   { v: "agg", items: [[type, value]...] }  { v: "gep", srcTy, base:[ty,val], idx:[[ty,val]...] }
//   { v: "cast", op, from:[ty,val], to }

function hexDouble(tok) {
  const hex = tok.slice(2);
  const buf = new DataView(new ArrayBuffer(8));
  buf.setBigUint64(0, BigInt("0x" + hex));
  return buf.getFloat64(0);
}

function decodeBytes(s) {
  const out = [];
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "\\") {
      if (s[i + 1] === "\\") { out.push(92); i++; }
      else { out.push(parseInt(s.substr(i + 1, 2), 16)); i += 2; }
    } else {
      const code = s.charCodeAt(i);
      if (code < 0x80) out.push(code);
      else for (const b of new TextEncoder().encode(s[i])) out.push(b);
    }
  }
  return out;
}

function parseValue(c, named) {
  const tok = c.next();
  if (typeof tok === "object") {
    if (tok.bytes !== undefined) return { v: "bytes", data: decodeBytes(tok.bytes) };
    throw new Error("IR: unexpected string");
  }
  if (tok[0] === "%") return { v: "local", name: tok.slice(1) };
  if (tok[0] === "@") return { v: "global", name: tok.slice(1) };
  if (tok === "null") return { v: "null" };
  if (tok === "true") return { v: "int", big: 1n };
  if (tok === "false") return { v: "int", big: 0n };
  if (tok === "undef" || tok === "poison") return { v: "undef" };
  if (tok === "zeroinitializer") return { v: "zero" };
  if (tok === "{" || tok === "[" || (tok === "<" && c.peek() === "{")) {
    if (tok === "<") c.next();
    const close = tok === "[" ? "]" : "}";
    const items = [];
    if (!c.eat(close)) {
      do {
        const ty = parseType(c, named);
        items.push([ty, parseValue(c, named)]);
      } while (c.eat(","));
      c.expect(close);
    }
    if (tok === "<") c.expect(">");
    return { v: "agg", items };
  }
  if (tok === "getelementptr") {
    c.eat("inbounds");
    c.expect("(");
    const srcTy = parseType(c, named);
    c.expect(",");
    const bty = parseType(c, named);
    const base = [bty, parseValue(c, named)];
    const idx = [];
    while (c.eat(",")) {
      c.eat("inrange");
      const ity = parseType(c, named);
      idx.push([ity, parseValue(c, named)]);
    }
    c.expect(")");
    return { v: "gep", srcTy, base, idx };
  }
  if (tok === "ptrtoint" || tok === "inttoptr" || tok === "bitcast") {
    c.expect("(");
    const fty = parseType(c, named);
    const fv = parseValue(c, named);
    c.expect("to");
    const to = parseType(c, named);
    c.expect(")");
    return { v: "cast", op: tok, from: [fty, fv], to };
  }
  if (/^0x[0-9A-Fa-f]+$/.test(tok)) return { v: "float", num: hexDouble(tok) };
  if (/^-?\d+$/.test(tok)) return { v: "int", big: BigInt(tok) };
  if (/^[-+]?(\d+\.?\d*([eE][-+]?\d+)?|inf|nan)$/.test(tok)) return { v: "float", num: Number(tok) };
  throw new Error(`IR: cannot read value ${JSON.stringify(tok)}`);
}

// ───────────────────────── module parsing ─────────────────────────

const LINKAGE = new Set(["private", "internal", "external", "linkonce", "linkonce_odr", "weak", "weak_odr", "common",
  "appending", "extern_weak", "available_externally", "unnamed_addr", "local_unnamed_addr", "dso_local", "hidden",
  "protected", "default", "thread_local", "externally_initialized"]);

function parseModule(text) {
  const named = Object.create(null);
  const globals = [];
  const functions = [];
  const declares = Object.create(null);
  const lines = text.split("\n");
  let fn = null;
  for (let ln = 0; ln < lines.length; ln++) {
    const raw = lines[ln];
    const line = raw.trim();
    if (!line || line[0] === ";") continue;
    if (fn) {
      if (line === "}") { functions.push(fn); fn = null; continue; }
      const lab = /^("?)([^":\s]+)\1:(\s|$)/.exec(line);
      if (lab && !line.includes("=")) {
        fn.blocks.push({ name: lab[2], insts: [] });
        continue;
      }
      if (!fn.blocks.length) fn.blocks.push({ name: "", insts: [] });
      fn.blocks[fn.blocks.length - 1].insts.push(tokenize(line));
      continue;
    }
    if (line.startsWith("define ")) {
      const c = new Cursor(tokenize(line));
      c.next();
      while (LINKAGE.has(c.peek()) || /^(noundef|zeroext|signext|fastcc|ccc|dso_local)$/.test(c.peek())) c.next();
      const ret = parseType(c, named);
      const name = c.next().slice(1);
      c.expect("(");
      const params = [];
      if (!c.eat(")")) {
        do {
          if (c.eat("...")) break;
          const ty = parseType(c, named);
          while (typeof c.peek() === "string" && c.peek()[0] !== "%" && c.peek() !== "," && c.peek() !== ")") c.next();
          const pn = (c.peek() && c.peek()[0] === "%") ? c.next().slice(1) : String(params.length);
          params.push({ ty, name: pn });
        } while (c.eat(","));
        c.expect(")");
      }
      fn = { name, ret, params, blocks: [] };
      continue;
    }
    if (line.startsWith("declare ")) {
      const c = new Cursor(tokenize(line));
      c.next();
      while (LINKAGE.has(c.peek()) || /^(noundef|zeroext|signext|dso_local)$/.test(c.peek())) c.next();
      const ret = parseType(c, named);
      declares[c.next().slice(1)] = { ret };
      continue;
    }
    if (line[0] === "%") {                                   // named type
      const c = new Cursor(tokenize(line));
      const name = c.next().slice(1);
      c.expect("=");
      c.expect("type");
      if (c.peek() === "opaque") { named[name] = { k: "struct", fields: [] }; continue; }
      named[name] = parseType(c, named);
      continue;
    }
    if (line[0] === "@") {                                   // global
      const c = new Cursor(tokenize(line));
      const name = c.next().slice(1);
      c.expect("=");
      let tls = false;
      while (LINKAGE.has(c.peek()) || /^addrspace/.test(c.peek())) { if (c.peek() === "thread_local") tls = true; c.next(); }
      const kind = c.next();                                 // global | constant
      if (kind !== "global" && kind !== "constant") continue; // aliases etc. are not used
      const ty = parseType(c, named);
      let init = { v: "zero" };
      if (!c.done() && c.peek() !== ",") init = parseValue(c, named);
      globals.push({ name, ty, init, tls });
      continue;
    }
    // target datalayout, attributes #0 = ..., source_filename: nothing to do
  }
  return { named, globals, functions, declares };
}

// ───────────────────────── printf ─────────────────────────

function cFormatG(x, prec, alt, upper) {
  if (!isFinite(x)) return x !== x ? (upper ? "NAN" : "nan") : (x < 0 ? "-" : "") + (upper ? "INF" : "inf");
  if (prec === 0) prec = 1;
  if (x === 0) {
    const s = (1 / x < 0) ? "-0" : "0";
    return alt ? s + "." + "0".repeat(prec - 1) : s;
  }
  const exp = parseInt(x.toExponential(prec - 1).split("e")[1], 10);
  let s;
  if (exp < -4 || exp >= prec) {
    s = x.toExponential(prec - 1);
    let [m, e] = s.split("e");
    if (!alt && m.includes(".")) m = m.replace(/\.?0+$/, "");
    const en = parseInt(e, 10);
    s = m + "e" + (en < 0 ? "-" : "+") + String(Math.abs(en)).padStart(2, "0");
  } else {
    s = x.toFixed(Math.max(0, prec - 1 - exp));
    if (!alt && s.includes(".")) s = s.replace(/\.?0+$/, "");
  }
  return upper ? s.toUpperCase() : s;
}

function cFormatE(x, prec, upper) {
  if (!isFinite(x)) return cFormatG(x, 6, false, upper);
  let [m, e] = x.toExponential(prec).split("e");
  const en = parseInt(e, 10);
  const s = m + "e" + (en < 0 ? "-" : "+") + String(Math.abs(en)).padStart(2, "0");
  return upper ? s.toUpperCase() : s;
}

// ───────────────────────── the loader ─────────────────────────

const FN_BASE = 0xF0000000;            // fake addresses for function pointers
const DATA_BASE = 4096;                // page 0 stays unused, so address 0 is never valid
const STACK_SIZE = 8 << 20;

class QuillExit extends Error {
  constructor(code) { super("exit " + code); this.code = code; }
}
class QuillTrap extends Error {}

function load(irText, opts = {}) {
  const mod = parseModule(irText);
  const write = opts.write || (() => {});
  const stdin = typeof opts.stdin === "string" ? new TextEncoder().encode(opts.stdin) : (opts.stdin || new Uint8Array());
  let stdinPos = 0;

  // ── memory ──
  let buf;
  const maxBytes = opts.maxMemory || (1024 << 20);
  try { buf = new ArrayBuffer(64 << 20, { maxByteLength: maxBytes }); } catch { buf = null; }
  if (!buf || !buf.resizable) buf = new ArrayBuffer(Math.min(maxBytes, 256 << 20));
  let D = new DataView(buf);
  let U8 = new Uint8Array(buf);
  function ensure(end) {
    if (end <= buf.byteLength) return;
    if (!buf.resizable || end > buf.maxByteLength) throw new QuillTrap("out of memory");
    let n = buf.byteLength;
    while (n < end) n *= 2;
    buf.resize(Math.min(n, buf.maxByteLength));
    D = new DataView(buf);        // length-tracking views would do, but stay compatible
    U8 = new Uint8Array(buf);
    for (const f of growHooks) f(D, U8);
  }
  const growHooks = [];

  // ── globals ──
  const gaddr = Object.create(null);
  let top = DATA_BASE;
  for (const g of mod.globals) {
    const L = layout(g.ty);
    const al = Math.max(16, L.align);
    top = (top + al - 1) & ~(al - 1);
    gaddr[g.name] = top;
    top += Math.max(L.size, 1);
  }
  const fnIndex = Object.create(null);
  const fnNames = [];
  for (const f of mod.functions) { fnIndex[f.name] = fnNames.length; fnNames.push(f.name); }
  for (const d of Object.keys(mod.declares)) if (!(d in fnIndex)) { fnIndex[d] = fnNames.length; fnNames.push(d); }
  const fnAddr = name => FN_BASE + fnIndex[name] * 16;

  const stackBase = (top + 4095) & ~4095;
  const stackEnd = stackBase + STACK_SIZE;
  const heapBase = stackEnd + 4096;
  ensure(heapBase + (1 << 20));

  function constAddr(val) {          // value -> number, for pointers in constants
    switch (val.v) {
      case "null": case "zero": case "undef": return 0;
      case "global":
        if (val.name in gaddr) return gaddr[val.name];
        if (val.name in fnIndex) return fnAddr(val.name);
        throw new Error(`IR: unknown global @${val.name}`);
      case "gep": return gepConst(val);
      case "cast": return Number(constInt(val));
      case "int": return Number(val.big);
      default: throw new Error(`IR: not a constant address: ${val.v}`);
    }
  }
  function constInt(val) {          // value -> BigInt
    switch (val.v) {
      case "int": return val.big;
      case "null": case "zero": case "undef": return 0n;
      case "cast":
        if (val.op === "ptrtoint") return BigInt(constAddr(val.from[1]));
        return constInt(val.from[1]);
      case "global": case "gep": return BigInt(constAddr(val));
      default: throw new Error(`IR: not a constant integer: ${val.v}`);
    }
  }
  function gepConst(val) {
    let addr = constAddr(val.base[1]);
    let ty = val.srcTy;
    val.idx.forEach(([, iv], k) => {
      const i = Number(constInt(iv));
      if (k === 0) { addr += i * layout(ty).size; return; }
      const r = resolve(ty);
      if (r.k === "struct") { addr += layout(r).offsets[i]; ty = r.fields[i]; }
      else if (r.k === "arr") { ty = r.el; addr += i * layout(ty).size; }
      else throw new Error("IR: bad constant GEP");
    });
    return addr;
  }
  function storeConst(addr, ty, val) {
    const r = resolve(ty);
    if (val.v === "zero" || val.v === "undef") return;     // memory starts zeroed
    switch (r.k) {
      case "i1": case "i8": U8[addr] = Number(BigInt.asUintN(8, constInt(val))); return;
      case "i16": D.setInt16(addr, Number(BigInt.asIntN(16, constInt(val))), true); return;
      case "i32": D.setInt32(addr, Number(BigInt.asIntN(32, constInt(val))), true); return;
      case "i64": D.setBigInt64(addr, BigInt.asIntN(64, constInt(val)), true); return;
      case "double": D.setFloat64(addr, val.v === "float" ? val.num : Number(constInt(val)), true); return;
      case "float": D.setFloat32(addr, val.v === "float" ? val.num : Number(constInt(val)), true); return;
      case "ptr": D.setBigUint64(addr, BigInt(constAddr(val)), true); return;
      case "arr": {
        const es = layout(r.el).size;
        if (val.v === "bytes") { U8.set(val.data, addr); return; }
        val.items.forEach(([t, v], i) => storeConst(addr + i * es, t, v));
        return;
      }
      case "struct": {
        const L = layout(r);
        val.items.forEach(([t, v], i) => storeConst(addr + L.offsets[i], t, v));
        return;
      }
      default: throw new Error(`IR: cannot store constant of type ${r.k}`);
    }
  }
  for (const g of mod.globals) storeConst(gaddr[g.name], g.ty, g.init);

  // ── heap: size classes of 16 bytes below 4 KiB, first fit above ──
  let heapTop = heapBase;
  const small = new Map();          // size -> [free payload addresses]
  const large = [];                 // [size, payload] free blocks
  function malloc(n) {
    n = Number(n);
    const size = Math.max(16, (n + 15) & ~15);
    let p = 0;
    if (size <= 4096) {
      const list = small.get(size);
      if (list && list.length) p = list.pop();
    } else {
      for (let i = 0; i < large.length; i++) {
        if (large[i][0] >= size) { p = large[i][1]; large.splice(i, 1); break; }
      }
    }
    if (!p) {
      p = heapTop + 16;
      ensure(p + size);
      heapTop = p + size;
      D.setFloat64(p - 16, size, true);   // header: block size
    }
    return p;
  }
  function blockSize(p) { return D.getFloat64(p - 16, true); }
  function free(p) {
    if (!p) return;
    const size = blockSize(p);
    if (size <= 4096) {
      let list = small.get(size);
      if (!list) small.set(size, list = []);
      list.push(p);
    } else large.push([size, p]);
  }
  function calloc(a, b) {
    const n = Number(a) * Number(b);
    const p = malloc(n);
    U8.fill(0, p, p + Math.max(16, (n + 15) & ~15));
    return p;
  }
  function realloc(p, n) {
    if (!p) return malloc(n);
    n = Number(n);
    const have = blockSize(p);
    if (n <= have) return p;
    const q = malloc(n);
    U8.copyWithin(q, p, p + have);
    free(p);
    return q;
  }

  // ── C strings and output ──
  function cstrLen(p) { let q = p; while (U8[q]) q++; return q - p; }
  function cstrBytes(p) { return U8.slice(p, p + cstrLen(p)); }
  let outBuf = [];
  let outLen = 0;
  let outFd = 1;
  function emit(bytes, fd = 1) {
    if (fd !== outFd) { flush(); outFd = fd; }
    outBuf.push(bytes);
    outLen += bytes.length;
    if (outLen > 4096) flush();
  }
  function flush() {
    if (!outLen) return;
    const all = new Uint8Array(outLen);
    let o = 0;
    for (const b of outBuf) { all.set(b, o); o += b.length; }
    outBuf = []; outLen = 0;
    write(all, outFd);
  }
  const enc = new TextEncoder();

  function format(fmtPtr, args) {
    const f = cstrBytes(fmtPtr);
    const out = [];
    let ai = 0;
    const pushStr = s => { for (const b of enc.encode(s)) out.push(b); };
    for (let i = 0; i < f.length; i++) {
      const ch = f[i];
      if (ch !== 37) { out.push(ch); continue; }          // '%'
      i++;
      let flags = "";
      while ("-+ 0#".includes(String.fromCharCode(f[i]))) flags += String.fromCharCode(f[i++]);
      let width = 0;
      if (f[i] === 42) { width = Number(args[ai++]); i++; }
      while (f[i] >= 48 && f[i] <= 57) width = width * 10 + (f[i++] - 48);
      let prec = -1;
      if (f[i] === 46) {
        i++; prec = 0;
        if (f[i] === 42) { prec = Number(args[ai++]); i++; }
        while (f[i] >= 48 && f[i] <= 57) prec = prec * 10 + (f[i++] - 48);
      }
      let longArg = false;
      while ("hlLqjzt".includes(String.fromCharCode(f[i]))) { if ("lLqjzt".includes(String.fromCharCode(f[i]))) longArg = true; i++; }
      const conv = String.fromCharCode(f[i]);
      let s;
      const arg = args[ai];
      switch (conv) {
        case "%": out.push(37); continue;
        case "d": case "i": {
          ai++;
          let v = typeof arg === "bigint" ? arg : BigInt(Math.trunc(arg));
          s = (v < 0n ? -v : v).toString();
          if (prec >= 0) s = s.padStart(prec, "0");
          s = (v < 0n ? "-" : flags.includes("+") ? "+" : flags.includes(" ") ? " " : "") + s;
          break;
        }
        case "u": case "x": case "X": case "o": {
          ai++;
          let v = typeof arg === "bigint" ? BigInt.asUintN(64, arg) : longArg ? BigInt.asUintN(64, BigInt(Math.trunc(arg))) : BigInt(arg >>> 0);
          s = v.toString(conv === "u" ? 10 : conv === "o" ? 8 : 16);
          if (conv === "X") s = s.toUpperCase();
          if (prec >= 0) s = s.padStart(prec, "0");
          if (flags.includes("#") && v !== 0n && conv !== "u") s = (conv === "o" ? "0" : conv === "x" ? "0x" : "0X") + s;
          break;
        }
        case "c": ai++; out.push(Number(arg) & 255); continue;
        case "s": {
          ai++;
          let bytes = arg ? cstrBytes(arg) : enc.encode("(null)");
          if (prec >= 0) bytes = bytes.slice(0, prec);
          const pad = Math.max(0, width - bytes.length);
          if (!flags.includes("-")) for (let k = 0; k < pad; k++) out.push(32);
          for (const b of bytes) out.push(b);
          if (flags.includes("-")) for (let k = 0; k < pad; k++) out.push(32);
          continue;
        }
        case "p": ai++; s = "0x" + Number(arg).toString(16); break;
        case "g": case "G": ai++; s = cFormatG(Number(arg), prec < 0 ? 6 : prec, flags.includes("#"), conv === "G"); break;
        case "e": case "E": ai++; s = cFormatE(Number(arg), prec < 0 ? 6 : prec, conv === "E"); break;
        case "f": case "F": ai++; {
          const x = Number(arg);
          s = isFinite(x) ? x.toFixed(prec < 0 ? 6 : prec) : cFormatG(x, 6, false, conv === "F");
          break;
        }
        default: s = "%" + conv;
      }
      if (/[dieEfFgG]/.test(conv) && !s.startsWith("-") && !/[+ ]/.test(s[0])) {
        if (flags.includes("+")) s = "+" + s; else if (flags.includes(" ")) s = " " + s;
      }
      if (s.length < width) {
        if (flags.includes("-")) s = s.padEnd(width);
        else if (flags.includes("0") && /[diuxXoeEfFgG]/.test(conv)) {
          const sign = /^[-+ ]/.test(s) ? s[0] : "";
          s = sign + s.slice(sign.length).padStart(width - sign.length, "0");
        } else s = s.padStart(width);
      }
      pushStr(s);
    }
    return Uint8Array.from(out);
  }

  // ── libc ──
  const atexits = [];
  const X = {
    printf(fmt, ...a) { const b = format(fmt, a); emit(b); return b.length; },
    dprintf(fd, fmt, ...a) { const b = format(fmt, a); emit(b, fd === 2 ? 2 : 1); return b.length; },
    snprintf(dst, cap, fmt, ...a) {
      const b = format(fmt, a);
      const n = Number(cap);
      if (n > 0) { const k = Math.min(b.length, n - 1); U8.set(b.subarray(0, k), dst); U8[dst + k] = 0; }
      return b.length;
    },
    puts(p) { emit(cstrBytes(p)); emit(Uint8Array.of(10)); return 0; },
    putchar(c) { emit(Uint8Array.of(c & 255)); return c; },
    fputs(p) { emit(cstrBytes(p)); return 0; },
    fputc(c) { emit(Uint8Array.of(c & 255)); return c; },
    fwrite(p, sz, n) { const k = Number(sz) * Number(n); emit(U8.slice(p, p + k)); return n; },
    fflush() { flush(); return 0; },
    getchar() { flush(); return stdinPos < stdin.length ? stdin[stdinPos++] : -1; },
    strlen(p) { return cstrLen(p); },
    strcmp(a, b) {
      for (;;) {
        const x = U8[a++], y = U8[b++];
        if (x !== y) return x - y;
        if (!x) return 0;
      }
    },
    memcmp(a, b, n) {
      n = Number(n);
      for (let i = 0; i < n; i++) { const d = U8[a + i] - U8[b + i]; if (d) return d; }
      return 0;
    },
    malloc, calloc, realloc, free,
    getentropy(p, n) {
      n = Number(n);
      const bytes = new Uint8Array(n);
      if (root.crypto && root.crypto.getRandomValues) root.crypto.getRandomValues(bytes);
      else for (let i = 0; i < n; i++) bytes[i] = (Math.random() * 256) | 0;
      U8.set(bytes, p);
      return 0;
    },
    pthread_create(t, attr, fn, arg) {     // one thread at a time: run it to the end now
      D.setBigUint64(t, 1n, true);
      FT(fn)(arg);
      return 0;
    },
    pthread_join() { return 0; },
    pthread_mutex_init() { return 0; },
    pthread_mutex_lock() { return 0; },
    pthread_mutex_unlock() { return 0; },
    pthread_mutex_destroy() { return 0; },
    usleep(us) {
      flush();
      const end = Date.now() + Math.min(Number(us) / 1000, 2000);
      while (Date.now() < end) { /* a worker can afford to spin briefly */ }
      return 0;
    },
    exit(code) { throw new QuillExit(code | 0); },
    abort() { throw new QuillTrap("abort"); },
    atexit(fn) { atexits.push(fn); return 0; },
    sqrt: Math.sqrt, sin: Math.sin, cos: Math.cos, tan: Math.tan, asin: Math.asin, acos: Math.acos,
    atan: Math.atan, exp: Math.exp, log: Math.log, log10: Math.log10, floor: Math.floor, ceil: Math.ceil,
    trunc: Math.trunc, fabs: Math.abs, sinh: Math.sinh, cosh: Math.cosh, tanh: Math.tanh,
    atan2: Math.atan2, pow: Math.pow, fmod: (a, b) => a % b,
    round: x => (x < 0 ? -Math.floor(-x + 0.5) : Math.floor(x + 0.5)),
    quill_console_init() {},
    "llvm.memcpy.p0.p0.i64"(d, s, n) { n = Number(n); U8.copyWithin(d, s, s + n); },
    "llvm.memmove.p0.p0.i64"(d, s, n) { n = Number(n); U8.copyWithin(d, s, s + n); },
    "llvm.memset.p0.i64"(d, v, n) { n = Number(n); U8.fill(v & 255, d, d + n); },
  };
  X.memcpy = (d, s, n) => { X["llvm.memcpy.p0.p0.i64"](d, s, n); return d; };
  X.memmove = (d, s, n) => { X["llvm.memmove.p0.p0.i64"](d, s, n); return d; };
  X.memset = (d, v, n) => { X["llvm.memset.p0.i64"](d, v, n); return d; };
  X["llvm.trap"] = () => { throw new QuillTrap("trap"); };

  // ── translation ──
  const jsName = s => "v_" + s.replace(/[^A-Za-z0-9_]/g, c => "$" + c.charCodeAt(0).toString(16));
  const fnJs = name => "f" + fnIndex[name];

  function lit(ty, val) {     // operand -> JS expression
    const r = resolve(ty);
    switch (val.v) {
      case "local": return jsName(val.name);
      case "global":
        if (val.name in gaddr) return String(gaddr[val.name]);
        return String(fnAddr(val.name));
      case "null": return "0";
      case "undef": case "zero":
        return "0";
      case "int":
        if (r.k === "i64") return i64lit(val.big);
        if (r.k === "ptr") return String(Number(val.big));
        if (r.k === "double" || r.k === "float") return String(Number(val.big));
        if (r.k === "i1") return String(Number(val.big & 1n));
        return String(Number(BigInt.asIntN(INT_BITS[r.k], val.big)));
      case "float": {
        let x = val.num;
        if (r.k === "float") x = Math.fround(x);
        if (x !== x) return "NaN";
        if (x === Infinity) return "Infinity";
        if (x === -Infinity) return "-Infinity";
        if (x === 0 && 1 / x < 0) return "-0";
        return String(x);
      }
      case "gep": case "cast": {
        if (r.k === "i64") return i64lit(constInt(val));
        return String(constAddr(val));
      }
      default: throw new Error(`IR: cannot use ${val.v} here`);
    }
  }

  function i64lit(big) {       // the canonical literal for a 64-bit constant
    const x = BigInt.asIntN(64, big);
    return x >= -9007199254740991n && x <= 9007199254740991n ? String(Number(x)) : x + "n";
  }
  function wrap(k, e) {        // wrap an integer expression to its width
    switch (k) {
      case "i64": return `BigInt.asIntN(64,${e})`;
      case "i32": return `((${e})|0)`;
      case "i16": return `((${e})<<16>>16)`;
      case "i8": return `((${e})<<24>>24)`;
      case "i1": return `((${e})&1)`;
      default: throw new Error("IR: wrap " + k);
    }
  }
  function unsigned(k, e) {
    switch (k) {
      case "i64": return `U(${e})`;
      case "i32": return `((${e})>>>0)`;
      case "i16": return `((${e})&65535)`;
      case "i8": return `((${e})&255)`;
      case "i1": return `((${e})&1)`;
      case "ptr": return `(${e})`;
    }
    throw new Error("IR: unsigned " + k);
  }
  function loadExpr(ty, p) {
    switch (resolve(ty).k) {
      case "i64": return `L64(${p})`;
      case "i32": return `D.getInt32(${p},true)`;
      case "i16": return `D.getInt16(${p},true)`;
      case "i8": return `D.getInt8(${p})`;
      case "i1": return `(U8[${p}]&1)`;
      case "ptr": return `D.getUint32(${p},true)`;
      case "double": return `D.getFloat64(${p},true)`;
      case "float": return `D.getFloat32(${p},true)`;
    }
    throw new Error("IR: load of " + resolve(ty).k);
  }
  function storeStmt(ty, v, p) {
    switch (resolve(ty).k) {
      case "i64": return `S64(${p},${v});`;
      case "i32": return `D.setInt32(${p},${v},true);`;
      case "i16": return `D.setInt16(${p},${v},true);`;
      case "i8": return `D.setInt8(${p},${v});`;
      case "i1": return `U8[${p}]=${v};`;
      case "ptr": return `{const _p=${p};D.setUint32(_p,${v},true);D.setUint32(_p+4,0,true);}`;
      case "double": return `D.setFloat64(${p},${v},true);`;
      case "float": return `D.setFloat32(${p},${v},true);`;
    }
    throw new Error("IR: store of " + resolve(ty).k);
  }
  const num = (ty, e) => resolve(ty).k === "i64" ? `Number(${e})` : e;

  function translate(fn) {
    const blocks = fn.blocks;
    const bIndex = Object.create(null);
    blocks.forEach((b, i) => { bIndex[b.name] = i; });
    const locals = new Set();
    const phis = blocks.map(() => []);        // per block: [name, ty, [[val, fromBlock]...]]
    const body = blocks.map(() => []);
    let usesStack = false;

    // mem2reg, simply: an alloca of one scalar whose address is only ever the pointer operand
    // of loads and stores of that same type becomes a plain JavaScript variable.
    const SCALAR = /^(i1|i8|i16|i32|i64|double|float|ptr)$/;
    const promoted = new Set();
    {
      const cand = new Map();   // name -> type
      const uses = new Map();   // name -> [total, good]
      for (const b of blocks) for (const t of b.insts) {
        if (t[0] && t[0][0] === "%" && t[1] === "=" && t[2] === "alloca" && SCALAR.test(t[3]) && (t.length === 4 || t[4] === ",") &&
            (t.length === 4 || t[5] === "align")) cand.set(t[0].slice(1), t[3]);
      }
      if (cand.size) {
        for (const b of blocks) for (const t of b.insts) {
          let good = null;
          let i = 0;
          if (t[0] && t[0][0] === "%" && t[1] === "=") i = 2;
          if (t[i] === "load" && !["atomic", "volatile"].includes(t[i + 1]) && t[i + 2] === "," && t[i + 3] === "ptr")
            good = [t[i + 4], t[i + 1], i + 4];
          else if (t[i] === "store" && !["atomic", "volatile"].includes(t[i + 1]) && t[i + 3] === "," && t[i + 4] === "ptr")
            good = [t[i + 5], t[i + 1], i + 5];
          for (let k = 0; k < t.length; k++) {
            const tok = t[k];
            if (typeof tok !== "string" || tok[0] !== "%") continue;
            const nm = tok.slice(1);
            if (!cand.has(nm)) continue;
            if (k === 0 && t[1] === "=") continue;      // the alloca itself
            const u = uses.get(nm) || [0, 0];
            u[0]++;
            if (good && good[2] === k && good[1] === cand.get(nm)) u[1]++;
            uses.set(nm, u);
          }
        }
        for (const [nm] of cand) { const u = uses.get(nm) || [0, 0]; if (u[0] === u[1]) promoted.add(nm); }
      }
    }

    for (let bi = 0; bi < blocks.length; bi++) {
      for (const toks of blocks[bi].insts) {
        try { translateInst(bi, toks); } catch (e) {
          e.message += `\n  in @${fn.name}: ${toks.map(t => typeof t === "string" ? t : JSON.stringify(t)).join(" ")}`;
          throw e;
        }
      }
    }
    function translateInst(bi, toks) {
      {
        const c = new Cursor(toks);
        let res = null;
        if (typeof c.peek() === "string" && c.peek()[0] === "%" && c.peek(1) === "=") {
          res = c.next().slice(1); c.next();
          locals.add(res);
        }
        const op = c.next();
        const out = body[bi];
        const R = res && jsName(res);
        const binInt = { add: "+", sub: "-", mul: "*", and: "&", or: "|", xor: "^" };
        if (op in binInt || op === "shl" || op === "lshr" || op === "ashr" || op === "sdiv" || op === "udiv" ||
            op === "srem" || op === "urem") {
          while (["nuw", "nsw", "exact", "disjoint"].includes(c.peek())) c.next();
          const ty = parseType(c, mod.named); const k = resolve(ty).k;
          const a = lit(ty, parseValue(c, mod.named)); c.expect(","); const b = lit(ty, parseValue(c, mod.named));
          let e;
          if (k === "i64") {
            e = `${op.toUpperCase()}(${a},${b})`;   // ADD, SUB, MUL, AND, OR, XOR, SHL, ASHR, LSHR, SDIV, SREM, UDIV, UREM
          } else {
            switch (op) {
              case "add": case "sub": e = wrap(k, `${a}${binInt[op]}${b}`); break;
              case "mul": e = k === "i32" ? `Math.imul(${a},${b})` : wrap(k, `${a}*${b}`); break;
              case "and": case "or": case "xor": e = wrap(k, `${a}${binInt[op]}${b}`); break;
              case "shl": e = wrap(k, `${a}<<${b}`); break;
              case "ashr": e = wrap(k, `${a}>>${b}`); break;
              case "lshr": e = wrap(k, `${unsigned(k, a)}>>>${b}`); break;
              case "sdiv": e = wrap(k, `NDIV(${a},${b})`); break;
              case "srem": e = wrap(k, `NREM(${a},${b})`); break;
              case "udiv": e = wrap(k, `NDIV(${unsigned(k, a)},${unsigned(k, b)})`); break;
              case "urem": e = wrap(k, `NREM(${unsigned(k, a)},${unsigned(k, b)})`); break;
            }
          }
          out.push(`${R}=${e};`);
        } else if (["fadd", "fsub", "fmul", "fdiv", "frem"].includes(op)) {
          while (/^(fast|nnan|ninf|nsz|arcp|contract|afn|reassoc)$/.test(c.peek())) c.next();
          const ty = parseType(c, mod.named);
          const a = lit(ty, parseValue(c, mod.named)); c.expect(","); const b = lit(ty, parseValue(c, mod.named));
          const sym = { fadd: "+", fsub: "-", fmul: "*", fdiv: "/", frem: "%" }[op];
          const e = `(${a}${sym}${b})`;
          out.push(`${R}=${resolve(ty).k === "float" ? `Math.fround${e}` : e};`);
        } else if (op === "fneg") {
          while (/^(fast|nnan|ninf|nsz)$/.test(c.peek())) c.next();
          const ty = parseType(c, mod.named);
          out.push(`${R}=-(${lit(ty, parseValue(c, mod.named))});`);
        } else if (op === "icmp") {
          const pred = c.next();
          const ty = parseType(c, mod.named); const k = resolve(ty).k;
          const a = lit(ty, parseValue(c, mod.named)); c.expect(","); const b = lit(ty, parseValue(c, mod.named));
          const sop = { eq: "===", ne: "!==", slt: "<", sle: "<=", sgt: ">", sge: ">=", ult: "<", ule: "<=", ugt: ">", uge: ">=" }[pred];
          const e = pred[0] === "u" ? `${unsigned(k, a)}${sop}${unsigned(k, b)}` : `${a}${sop}${b}`;
          out.push(`${R}=(${e})?1:0;`);
        } else if (op === "fcmp") {
          while (/^(fast|nnan|ninf|nsz)$/.test(c.peek())) c.next();
          const pred = c.next();
          const ty = parseType(c, mod.named);
          const a = lit(ty, parseValue(c, mod.named)); c.expect(","); const b = lit(ty, parseValue(c, mod.named));
          const P = {
            oeq: `${a}===${b}`, one: `(${a}<${b}||${a}>${b})`, olt: `${a}<${b}`, ole: `${a}<=${b}`, ogt: `${a}>${b}`,
            oge: `${a}>=${b}`, ord: `(${a}===${a}&&${b}===${b})`, uno: `(${a}!==${a}||${b}!==${b})`,
            ueq: `!(${a}<${b}||${a}>${b})`, une: `${a}!==${b}`, ult: `!(${a}>=${b})`, ule: `!(${a}>${b})`,
            ugt: `!(${a}<=${b})`, uge: `!(${a}<${b})`, true: "true", false: "false",
          }[pred];
          out.push(`${R}=(${P})?1:0;`);
        } else if (op === "select") {
          const ct = parseType(c, mod.named); const cv = lit(ct, parseValue(c, mod.named)); c.expect(",");
          const t1 = parseType(c, mod.named); const a = lit(t1, parseValue(c, mod.named)); c.expect(",");
          const t2 = parseType(c, mod.named); const b = lit(t2, parseValue(c, mod.named));
          out.push(`${R}=${cv}?${a}:${b};`);
        } else if (op === "alloca" && promoted.has(res)) {
          out.push(`${R}=0;`);
        } else if (op === "alloca") {
          const ty = parseType(c, mod.named);
          let count = "1";
          if (c.eat(",") && c.peek() !== "align") {
            const nt = parseType(c, mod.named);
            count = num(nt, lit(nt, parseValue(c, mod.named)));
          }
          usesStack = true;
          const size = layout(ty).size;
          out.push(`${R}=SP;SP=(SP+${size}*${count}+15)&~15;if(SP>${stackEnd})STACKOVERFLOW();`);
        } else if (op === "load") {
          c.eat("atomic"); c.eat("volatile");
          const ty = parseType(c, mod.named); c.expect(",");
          const pt = parseType(c, mod.named); const pv = parseValue(c, mod.named);
          if (pv.v === "local" && promoted.has(pv.name)) out.push(`${R}=${jsName(pv.name)};`);
          else out.push(`${R}=${loadExpr(ty, lit(pt, pv))};`);
        } else if (op === "store") {
          c.eat("atomic"); c.eat("volatile");
          const ty = parseType(c, mod.named); const v = lit(ty, parseValue(c, mod.named)); c.expect(",");
          const pt = parseType(c, mod.named); const pv = parseValue(c, mod.named);
          if (pv.v === "local" && promoted.has(pv.name)) out.push(`${jsName(pv.name)}=${v};`);
          else out.push(storeStmt(ty, v, lit(pt, pv)));
        } else if (op === "getelementptr") {
          c.eat("inbounds");
          let ty = parseType(c, mod.named); c.expect(",");
          const bt = parseType(c, mod.named); const base = lit(bt, parseValue(c, mod.named));
          let konst = 0;
          const terms = [];
          let first = true;
          while (c.eat(",")) {
            const it = parseType(c, mod.named); const iv = parseValue(c, mod.named);
            const isConst = iv.v === "int";
            if (first) {
              const sz = layout(ty).size;
              if (isConst) konst += Number(iv.big) * sz; else terms.push(`${num(it, lit(it, iv))}*${sz}`);
              first = false;
              continue;
            }
            const r = resolve(ty);
            if (r.k === "struct") { const fi = Number(iv.big); konst += layout(r).offsets[fi]; ty = r.fields[fi]; }
            else if (r.k === "arr") {
              ty = r.el; const sz = layout(ty).size;
              if (isConst) konst += Number(iv.big) * sz; else terms.push(`${num(it, lit(it, iv))}*${sz}`);
            } else throw new Error("IR: GEP into " + r.k);
          }
          out.push(`${R}=${[base, ...terms, ...(konst ? [konst] : [])].join("+")};`);
        } else if (["trunc", "zext", "sext", "fptrunc", "fpext", "fptoui", "fptosi", "uitofp", "sitofp",
                    "ptrtoint", "inttoptr", "bitcast"].includes(op)) {
          c.eat("nneg"); c.eat("nuw"); c.eat("nsw");
          const ft = parseType(c, mod.named); const v = lit(ft, parseValue(c, mod.named));
          c.expect("to");
          const tt = parseType(c, mod.named);
          const fk = resolve(ft).k, tk = resolve(tt).k;
          let e;
          switch (op) {
            case "trunc":
              e = fk === "i64" ? wrap(tk, `T32(${v})`) : wrap(tk, v);
              break;
            case "zext":
              e = unsigned(fk, v);
              break;
            case "sext":
              e = fk === "i1" ? `-(${v})` : v;
              break;
            case "fptrunc": e = tk === "float" ? `Math.fround(${v})` : v; break;
            case "fpext": e = v; break;
            case "fptosi": case "fptoui": e = tk === "i64" ? `F2I(${v})` : wrap(tk, `Math.trunc(${v})`); break;
            case "sitofp": e = fk === "i64" ? `Number(${v})` : v; break;
            case "uitofp": e = fk === "i64" ? `Number(U(${v}))` : unsigned(fk, v); break;
            case "ptrtoint": e = tk === "i64" ? v : wrap(tk, v); break;
            case "inttoptr": e = fk === "i64" ? `P(${v})` : unsigned(fk, v); break;
            case "bitcast": e = v; break;
          }
          if (tk === "float" && (op === "sitofp" || op === "uitofp")) e = `Math.fround(${e})`;
          out.push(`${R}=${e};`);
        } else if (op === "phi") {
          const ty = parseType(c, mod.named);
          const inc = [];
          do {
            c.expect("[");
            const v = parseValue(c, mod.named); c.expect(",");
            const from = c.next().slice(1); c.expect("]");
            inc.push([lit(ty, v), from]);
          } while (c.eat(","));
          phis[bi].push([R, inc]);
        } else if (op === "call" || op === "tail" || op === "musttail" || op === "notail") {
          if (op !== "call") c.expect("call");
          while (/^(fastcc|ccc|noundef|zeroext|signext|nonnull|nnan|ninf|nsz|fast)$/.test(c.peek())) c.next();
          const rty = parseType(c, mod.named);
          const callee = parseValue(c, mod.named);
          c.expect("(");
          const args = [];
          if (!c.eat(")")) {
            do {
              const at = parseType(c, mod.named);
              for (;;) {
                if (/^(noundef|zeroext|signext|nonnull|nocapture|readonly|immarg|noalias)$/.test(c.peek())) c.next();
                else if (c.peek() === "align" || c.peek() === "dereferenceable") { c.next(); c.next(); }
                else break;
              }
              args.push(lit(at, parseValue(c, mod.named)));
            } while (c.eat(","));
            c.expect(")");
          }
          let target;
          if (callee.v === "global") {
            if (definedNames.has(callee.name)) target = fnJs(callee.name);
            else {
              if (!(callee.name in X)) throw new Error(`the program calls ${callee.name}, which the in-browser runtime does not provide`);
              target = `X[${JSON.stringify(callee.name)}]`;
            }
          } else {
            target = `FT(${lit({ k: "ptr" }, callee)})`;
          }
          const call = `${target}(${args.join(",")})`;
          out.push(R && resolve(rty).k !== "void" ? `${R}=${call};` : `${call};`);
        } else if (op === "br") {
          if (c.peek() === "label") {
            c.next();
            out.push({ jump: c.next().slice(1) });
          } else {
            const ct = parseType(c, mod.named); const cv = lit(ct, parseValue(c, mod.named)); c.expect(",");
            c.expect("label"); const t = c.next().slice(1); c.expect(",");
            c.expect("label"); const f = c.next().slice(1);
            out.push({ cond: cv, t, f });
          }
        } else if (op === "switch") {
          const ty = parseType(c, mod.named); const v = lit(ty, parseValue(c, mod.named)); c.expect(",");
          c.expect("label"); const def = c.next().slice(1);
          const cases = [];
          if (c.eat("[")) {
            while (!c.eat("]")) {
              const ct = parseType(c, mod.named); const cv = lit(ct, parseValue(c, mod.named)); c.expect(",");
              c.expect("label"); cases.push([cv, c.next().slice(1)]);
            }
          }
          out.push({ sw: v, def, cases });
        } else if (op === "ret") {
          if (c.peek() === "void") out.push({ ret: null });
          else { const ty = parseType(c, mod.named); out.push({ ret: lit(ty, parseValue(c, mod.named)) }); }
        } else if (op === "unreachable") {
          out.push(`UNREACHABLE();`);
        } else if (op === "atomicrmw") {
          c.eat("volatile");
          const aop = c.next();
          const pt = parseType(c, mod.named); const p = lit(pt, parseValue(c, mod.named)); c.expect(",");
          const ty = parseType(c, mod.named); const v = lit(ty, parseValue(c, mod.named)); const k = resolve(ty).k;
          const nv = { add: "+", sub: "-", and: "&", or: "|", xor: "^" }[aop];
          const OPS = { add: "ADD", sub: "SUB", and: "AND", or: "OR", xor: "XOR" };
          const nexpr = aop === "xchg" ? v : k === "i64" ? `${OPS[aop]}(${R},${v})` : wrap(k, `${R}${nv}${v}`);
          out.push(`{const _p=${p};${R}=${loadExpr(ty, "_p")};${storeStmt(ty, nexpr, "_p")}}`);
        } else if (op === "cmpxchg") {
          c.eat("weak"); c.eat("volatile");
          const pt = parseType(c, mod.named); const p = lit(pt, parseValue(c, mod.named)); c.expect(",");
          const ty = parseType(c, mod.named); const cmp = lit(ty, parseValue(c, mod.named)); c.expect(",");
          const t2 = parseType(c, mod.named); const nv = lit(t2, parseValue(c, mod.named));
          out.push(`{const _p=${p};const _o=${loadExpr(ty, "_p")};const _ok=_o===${cmp};if(_ok)${storeStmt(ty, nv, "_p")}${R}=[_o,_ok?1:0];}`);
        } else if (op === "extractvalue") {
          parseType(c, mod.named);
          const v = lit({ k: "ptr" }, parseValue(c, mod.named));
          const idx = [];
          while (c.eat(",")) idx.push(Number(c.next()));
          out.push(`${R}=${v}${idx.map(i => `[${i}]`).join("")};`);
        } else if (op === "fence") {
          // one thread: nothing to order
        } else {
          throw new Error(`IR: instruction ${op} is not supported (in @${fn.name})`);
        }
      }
    }

    // emit
    const params = fn.params.map(p => jsName(p.name));
    for (const p of fn.params) locals.delete(p.name);
    const L = [];
    L.push(`function ${fnJs(fn.name)}(${params.join(",")}){`);
    if (locals.size) L.push(`let ${[...locals].map(jsName).join(",")};`);
    if (usesStack) L.push(`const SP0=SP;`);
    const single = blocks.length === 1 && body[0].every(s => typeof s === "string" || "ret" in s);
    if (!single) L.push(`let B=0;for(;;)switch(B){`);
    const go = (from, to) => {
      const ti = bIndex[to];
      const ps = phis[ti];
      let s = "";
      if (ps.length) {
        const vals = ps.map(([, inc]) => {
          const m = inc.find(([, f]) => f === from);
          if (!m) throw new Error(`IR: phi in %${to} has no value from %${from}`);
          return m[0];
        });
        if (ps.length === 1) s += `${ps[0][0]}=${vals[0]};`;
        else {
          s += `{${vals.map((v, i) => `const _t${i}=${v};`).join("")}`;
          s += ps.map(([n], i) => `${n}=_t${i};`).join("") + "}";
        }
      }
      return s + `B=${ti};continue;`;
    };
    blocks.forEach((b, bi) => {
      if (!single) L.push(`case ${bi}:`);
      for (const s of body[bi]) {
        if (typeof s === "string") { L.push(s); continue; }
        if (s.jump !== undefined) L.push(go(b.name, s.jump));
        else if (s.cond !== undefined) L.push(`if(${s.cond}){${go(b.name, s.t)}}else{${go(b.name, s.f)}}`);
        else if (s.sw !== undefined) {
          L.push(`switch(${s.sw}){` + s.cases.map(([v, t]) => `case ${v}:{${go(b.name, t)}}`).join("") +
                 `default:{${go(b.name, s.def)}}}`);
        } else if ("ret" in s) {
          L.push(`${usesStack ? "SP=SP0;" : ""}return ${s.ret === null ? "" : s.ret};`);
        }
      }
    });
    if (!single) L.push(`}`);
    L.push(`}`);
    return L.join("\n");
  }

  const definedNames = new Set(mod.functions.map(f => f.name));
  const parts = [];
  for (const f of mod.functions) parts.push(translate(f));
  const table = fnNames.map(n => definedNames.has(n) ? fnJs(n) : (n in X ? `X[${JSON.stringify(n)}]` : "null"));
  const src = `
"use strict";
let D=env.D,U8=env.U8,SP=${stackBase};
env.growHooks.push((d,u)=>{D=d;U8=u;});
const X=env.X;
const MS=9007199254740991,T=4294967296;
const C=x=>{x=BigInt.asIntN(64,x);return x>=-9007199254740991n&&x<=9007199254740991n?Number(x):x;};
const B=x=>typeof x==="bigint"?x:BigInt(x);
const U=x=>typeof x==="number"&&x>=0?x:BigInt.asUintN(64,B(x));
const P=x=>typeof x==="number"?x:Number(BigInt.asUintN(64,x));
const T32=x=>typeof x==="number"?x|0:Number(BigInt.asIntN(32,x));
let I32=new Int32Array(D.buffer);
env.growHooks.push(d=>{I32=new Int32Array(d.buffer);});
const L64=p=>{let lo,hi;if((p&3)===0){const q=p>>2;lo=I32[q]>>>0;hi=I32[q+1];}else{lo=D.getUint32(p,true);hi=D.getInt32(p+4,true);}
  const v=hi*T+lo;return hi>=-2097152&&hi<=2097151&&v>=-MS?v:D.getBigInt64(p,true);};
const S64=(p,v)=>{if(typeof v==="number"){if((p&3)===0){const q=p>>2;I32[q]=v>>>0;I32[q+1]=Math.floor(v/T);}else{D.setUint32(p,v>>>0,true);D.setInt32(p+4,Math.floor(v/T),true);}}else D.setBigInt64(p,v,true);};
const ADD=(a,b)=>{if(typeof a==="number"&&typeof b==="number"){const r=a+b;if(r<=MS&&r>=-MS)return r;}return C(B(a)+B(b));};
const SUB=(a,b)=>{if(typeof a==="number"&&typeof b==="number"){const r=a-b;if(r<=MS&&r>=-MS)return r;}return C(B(a)-B(b));};
const MUL=(a,b)=>{if(typeof a==="number"&&typeof b==="number"){const r=a*b;if(r<=MS&&r>=-MS)return r||0;}return C(B(a)*B(b));};
const BIT=(a,b,f,g)=>{if(typeof a==="number"&&typeof b==="number"){if((a|0)===a&&(b|0)===b)return f(a,b);
  const hi=f(Math.floor(a/T),Math.floor(b/T)),lo=f(a>>>0,b>>>0)>>>0,v=hi*T+lo;if(v>=-MS)return v;}return C(g(B(a),B(b)));};
const AND=(a,b)=>BIT(a,b,(x,y)=>x&y,(x,y)=>x&y);
const OR=(a,b)=>BIT(a,b,(x,y)=>x|y,(x,y)=>x|y);
const XOR=(a,b)=>BIT(a,b,(x,y)=>x^y,(x,y)=>x^y);
const SHL=(a,s)=>{s=Number(s);if(typeof a==="number"){const r=a*2**s;if(r<=MS&&r>=-MS)return r||0;}return C(B(a)<<BigInt(s));};
const ASHR=(a,s)=>{s=Number(s);if(typeof a==="number")return Math.floor(a/2**s)||0;return C(a>>BigInt(s));};
const LSHR=(a,s)=>{s=Number(s);if(typeof a==="number"&&a>=0)return Math.floor(a/2**s);return C(BigInt.asUintN(64,B(a))>>BigInt(s));};
const Z=b=>{if(b===0)env.trap("division by zero");};
const SDIV=(a,b)=>{Z(b);if(typeof a==="number"&&typeof b==="number")return Math.trunc(a/b)||0;return C(B(a)/B(b));};
const SREM=(a,b)=>{Z(b);if(typeof a==="number"&&typeof b==="number")return a%b||0;return C(B(a)%B(b));};
const UDIV=(a,b)=>{Z(b);const x=U(a),y=U(b);if(typeof x==="number"&&typeof y==="number")return Math.floor(x/y);return C(B(x)/B(y));};
const UREM=(a,b)=>{Z(b);const x=U(a),y=U(b);if(typeof x==="number"&&typeof y==="number")return x%y;return C(B(x)%B(y));};
const NDIV=(a,b)=>{if(b===0)env.trap("division by zero");return Math.trunc(a/b);};
const NREM=(a,b)=>{if(b===0)env.trap("division by zero");return a%b;};
const F2I=x=>{if(x!==x)return 0;const t=Math.trunc(x);if(t<=MS&&t>=-MS)return t||0;return t>=9223372036854775807?9223372036854775807n:t<=-9223372036854775808?-9223372036854775808n:C(BigInt(t));};
const UNREACHABLE=()=>env.trap("unreachable code reached");
const STACKOVERFLOW=()=>env.trap("stack overflow");
${parts.join("\n")}
const TABLE=[${table.join(",")}];
function FT(p){const i=(p-${FN_BASE})/16;const f=TABLE[i];if(!f||i!==(i|0))env.trap("call through a bad function pointer");return f;}
return {main:${definedNames.has("main") ? fnJs("main") : "null"},FT,fn:n=>TABLE[n]};
`;
  const env = {
    D, U8, X, growHooks,
    trap(msg) { throw new QuillTrap(msg); },
  };
  let compiled;
  try {
    compiled = new Function("env", src)(env);
  } catch (e) {
    e.message = "IR translation produced invalid JavaScript: " + e.message;
    throw e;
  }
  function FT(p) { return compiled.FT(p); }

  const ctors = mod.globals.find(g => g.name === "llvm.global_ctors");

  return {
    source: src,
    run() {
      let code = 0;
      try {
        if (ctors && ctors.init.v === "agg") {
          for (const [, entry] of ctors.init.items) FT(constAddr(entry.items[1][1]))();
        }
        if (!compiled.main) throw new QuillTrap("the program has no main function");
        code = compiled.main() | 0;
        while (atexits.length) FT(atexits.pop())();
      } catch (e) {
        if (e instanceof QuillExit) {
          code = e.code;
          try { while (atexits.length) FT(atexits.pop())(); } catch (_) { /* already exiting */ }
        } else if (e instanceof QuillTrap) {
          flush();
          throw e;
        } else if (e instanceof RangeError && /call stack/i.test(e.message)) {
          flush();
          throw new QuillTrap("stack overflow: a method kept calling itself (recursion with no way to stop?)");
        } else {
          flush();
          throw e;
        }
      }
      flush();
      return code;
    },
    heapBytes: () => heapTop - heapBase,
  };
}

const QuillIR = { load, parseModule, QuillExit, QuillTrap, cFormatG };
if (typeof module === "object" && module.exports) module.exports = QuillIR;
root.QuillIR = QuillIR;
})(typeof globalThis !== "undefined" ? globalThis : this);
