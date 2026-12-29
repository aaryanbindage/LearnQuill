(function () {
  "use strict";
  const COURSE = window.COURSE || [];
  // Lesson/project numbers come from the order in lessons.js, so lessons can be inserted freely.
  let nLesson = 0, nProject = 0;
  const tagFor = s => /^p\d/.test(s) ? "Project " + (++nProject) : "Lesson " + (nLesson++);
  COURSE.forEach(p => p.items.forEach(i => { i.tag = tagFor(i[0]); }));
  const flat = COURSE.flatMap(p => p.items.map(i => ({ slug: i[0], tag: i.tag, title: i[1], part: p.part })));
  const store = {
    get() { try { return JSON.parse(localStorage.getItem("lq-done") || "[]"); } catch { return []; } },
    set(v) { try { localStorage.setItem("lq-done", JSON.stringify(v)); } catch {} },
  };
  const esc = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const slug = document.body.dataset.slug || "";
  const isHome = document.body.dataset.page === "home";
  const ENGINE = new URL("assets/engine/", document.baseURI).href;

  // Top-bar sections: the course itself, then the guides for people coming from elsewhere.
  const TABS = [["index.html", "Course", ""], ["from-js.html", '<span class="wide">From </span>JavaScript', "from-js"], ["from-react.html", '<span class="wide">From </span>React', "from-react"], ["docs.html", "Docs", "docs"]];

  // ---- theme ----
  try { const t = localStorage.getItem("lq-theme"); if (t) document.documentElement.dataset.theme = t; } catch {}
  function toggleTheme() {
    const dark = matchMedia("(prefers-color-scheme: dark)").matches;
    const cur = document.documentElement.dataset.theme || (dark ? "dark" : "light");
    const next = cur === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem("lq-theme", next); } catch {}
  }

  // ---- top bar ----
  const bar = document.createElement("header");
  bar.className = "topbar";
  bar.innerHTML = `<button class="btn" id="menuBtn" aria-label="Toggle lesson list">☰<span class="wide"> Lessons</span></button>
    <a class="brand" href="${isHome ? "./" : "index.html"}">Learn Quill</a>
    <nav class="tabs" aria-label="Sections">${TABS.map(([href, label, tabSlug]) =>
      `<a href="${href}"${(tabSlug ? slug === tabSlug : !TABS.some(t => t[2] && t[2] === slug)) ? ' aria-current="page"' : ""}>${label}</a>`).join("")}</nav>
    <span class="spacer"></span>
    <button class="btn" id="themeBtn">Theme</button>`;
  document.body.prepend(bar);
  bar.querySelector("#themeBtn").onclick = toggleTheme;

  function renderHome() {
    const done = store.get();
    const pct = Math.round(100 * done.length / flat.length);
    const next = flat.find(l => !done.includes(l.slug)) || flat[0];
    const hero = document.getElementById("hero-progress");
    if (hero) hero.innerHTML = `<div class="progress" role="progressbar" aria-label="Course progress" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><span style="width:${pct}%"></span></div>
      <div>${done.length} of ${flat.length} complete</div><p><a class="btn primary" href="${next.slug}.html">${done.length ? "Continue: " : "Start: "}${esc(next.tag)} — ${esc(next.title)}</a></p>`;
    const parts = document.getElementById("parts");
    if (parts) parts.innerHTML = COURSE.map(p => `<section class="part"><h2>${esc(p.part)}</h2>${p.items.map(i =>
      `<a href="${i[0]}.html"><span class="num">${i.tag}</span><span>${esc(i[1])}${done.includes(i[0]) ? " ✓" : ""}</span></a>`).join("")}</section>`).join("");
    const count = document.getElementById("count");
    if (count) count.textContent = `${nLesson} lessons · ${nProject} projects · runs in your browser`;
  }

  function renderLesson() {
    const done = store.get();
    const idx = flat.findIndex(l => l.slug === slug);
    const shell = document.createElement("div");
    shell.className = "shell";
    const side = document.createElement("nav");
    side.className = "sidebar"; side.setAttribute("aria-label", "Course lessons");
    side.innerHTML = COURSE.map(p => `<h4>${esc(p.part)}</h4>` + p.items.map(i =>
      `<a href="${i[0]}.html" ${i[0] === slug ? 'aria-current="page"' : ""}><span class="tick">${done.includes(i[0]) ? "✓" : ""}</span><span class="num">${i.tag.replace("Lesson ", "").replace("Project ", "P")}</span><span>${esc(i[1])}</span></a>`).join("")).join("");
    const main = document.querySelector("main");
    main.parentNode.insertBefore(shell, main);
    shell.append(side, main);
    const cur = side.querySelector("[aria-current]");
    if (cur) side.scrollTop = Math.max(0, cur.offsetTop - side.clientHeight / 2 + cur.offsetHeight / 2);
    document.getElementById("menuBtn").onclick = () => document.body.classList.toggle("nav-open");
    side.addEventListener("click", e => { if (e.target.closest("a")) document.body.classList.remove("nav-open"); });

    const art = main.querySelector("article");
    const h1 = art.querySelector("h1");
    if (h1 && idx >= 0) document.title = `${flat[idx].tag} — ${h1.textContent} · Learn Quill`;
    const meta = document.createElement("div"); meta.className = "meta";
    if (idx >= 0) meta.innerHTML = `<span class="chip">${esc(flat[idx].tag)}</span><span class="chip quiet">${esc(flat[idx].part)}</span>`;
    art.prepend(meta);
    if (idx < 0) return;
    const isDone = () => store.get().includes(slug);
    const row = document.createElement("div"); row.className = "done-row";
    const btn = document.createElement("button"); btn.className = "btn primary";
    const paint = () => { btn.textContent = isDone() ? "✓ Completed — undo" : "Mark lesson complete"; };
    btn.onclick = () => {
      let d = store.get(); d = isDone() ? d.filter(x => x !== slug) : [...d, slug]; store.set(d); paint();
      const t = side.querySelector("[aria-current] .tick"); if (t) t.textContent = isDone() ? "✓" : "";
    };
    paint(); row.append(btn); art.append(row);
    const pager = document.createElement("div"); pager.className = "pager";
    const prev = flat[idx - 1], nxt = flat[idx + 1];
    pager.innerHTML = (prev ? `<a class="prev" href="${prev.slug}.html"><small>← Previous</small>${esc(prev.title)}</a>` : "<span></span>") +
      (nxt ? `<a class="next" href="${nxt.slug}.html"><small>Next →</small>${esc(nxt.title)}</a>` : "");
    art.append(pager);
  }

  // ---- quizzes: <div class="quiz"><p>Question</p><button data-correct>A</button><button>B</button><p class="why">…</p></div>
  function upgradeQuizzes() {
    document.querySelectorAll(".quiz").forEach(q => {
      const opts = q.querySelectorAll(":scope > button");
      const why = q.querySelector(".why");
      opts.forEach(b => b.addEventListener("click", () => {
        const ok = b.hasAttribute("data-correct");
        b.classList.add(ok ? "right" : "wrong");
        if (ok) { opts.forEach(o => o.disabled = true); q.classList.add("solved"); if (why) why.hidden = false; }
        else b.disabled = true;
      }));
      if (why) why.hidden = true;
    });
  }

  // ---- static highlighting ----
  const QKW = "class|def|static|return|if|elif|else|while|for|in|new|self|true|false|null|and|or|xor|not|break|continue|pass|weak|public|private|protected|abstract|interface|super|instanceof|as|try|catch|finally|throw|bring|native|deinit";
  const QTYPES = "int|float|bool|str|void";
  const JSKW = "const|let|var|function|return|if|else|for|while|of|in|new|this|class|extends|import|export|from|default|async|await|try|catch|finally|throw|typeof|instanceof|null|undefined|true|false|type|interface|implements|private|public|readonly|static|switch|case|break|continue";
  const CKW = "int|char|void|return|if|else|while|for|struct|static|const|unsigned|long|double|float|include|define|typedef|sizeof|uint8_t|uint16_t|uint32_t|uint64_t|int64_t|size_t";
  function highlight(code, lang) {
    const e = esc(code);
    const none = "((?!x)x)";
    if (lang === "bash" || lang === "sh" || lang === "toml") return e.replace(/(^|\n)(\s*#[^\n]*)/g, '$1<span class="tk-c">$2</span>');
    let com, str, typ, num, kw;
    if (lang === "quill") {
      com = "(#[^\\n]*)"; str = '("(?:\\\\.|[^"\\\\\\n])*")';
      typ = "\\b(" + QTYPES + "|[A-Z]\\w*)\\b"; num = "(\\b(?:0x[\\dA-Fa-f_]+|0b[01_]+|\\d[\\d_]*(?:\\.\\d+)?(?:e[-+]?\\d+)?)\\b)"; kw = "\\b(" + QKW + ")\\b";
    } else if (lang === "js" || lang === "ts" || lang === "tsx") {
      com = "(\\/\\*[\\s\\S]*?\\*\\/|\\/\\/[^\\n]*)"; str = "(\"(?:\\\\.|[^\"\\\\\\n])*\"|'(?:\\\\.|[^'\\\\\\n])*'|`(?:\\\\.|[^`\\\\])*`)";
      typ = "\\b(number|string|boolean|void|any|[A-Z]\\w*)\\b"; num = "(\\b\\d+(?:\\.\\d+)?n?\\b)"; kw = "\\b(" + JSKW + ")\\b";
    } else if (lang === "c") {
      com = "(\\/\\*[\\s\\S]*?\\*\\/|\\/\\/[^\\n]*)"; str = "(\"(?:\\\\.|[^\"\\\\\\n])*\"|'(?:\\\\.|[^'\\\\\\n])*')";
      typ = none; num = "(\\b\\d+(?:\\.\\d+)?\\b)"; kw = "(#?\\b(?:" + CKW + ")\\b)";
    } else if (lang === "ir") {
      com = "(;[^\\n]*)"; str = '(c?"[^"\\n]*")'; typ = "(%[\\w.\"\\[\\]]+|@[\\w.\"\\[\\]]+)"; num = "(\\b-?\\d+(?:\\.\\d+)?\\b)";
      kw = "\\b(define|declare|ret|br|call|load|store|alloca|getelementptr|icmp|fcmp|add|sub|mul|sdiv|srem|and|or|xor|shl|ashr|lshr|phi|select|label|ptr|i1|i8|i32|i64|double|void|to|zext|sext|trunc|sitofp|fptosi|inbounds|global|constant|private|unnamed_addr|type|eq|ne|slt|sle|sgt|sge|ult|null|unreachable|atomicrmw|monotonic|align)\\b";
    } else if (lang === "asm") {
      com = "(;[^\\n]*|#[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/)"; str = '("[^"\\n]*")'; typ = "(%\\w+)"; num = "(\\$?\\b(?:0x[\\da-fA-F]+|\\d+)\\b)";
      kw = "\\b(mov[a-z]*|lea[a-z]*|call|ret|jmp|cmp[a-z]*|j[a-z]{1,3}|push[a-z]*|pop[a-z]*|add[a-z]*|sub[a-z]*|xor[a-z]*|and[a-z]*|or[a-z]*|hlt|cli|sti|lgdt|lidt|out[a-z]*|in[a-z]*|rdmsr|wrmsr)\\b";
    } else return e;
    const re = new RegExp([com, str, typ, num, kw].join("|"), "g");
    const cls = ["tk-c", "tk-s", "tk-t", "tk-n", "tk-k"];
    return e.replace(re, (m, ...g) => { const i = g.slice(0, 5).findIndex(x => x !== undefined); return i < 0 ? m : `<span class="${cls[i]}">${m}</span>`; });
  }
  const LANG_NAME = { js: "JavaScript", ts: "TypeScript", tsx: "TypeScript (React)", quill: "Quill", bash: "Terminal", sh: "Terminal", c: "C", ir: "LLVM IR", asm: "Assembly", toml: "quill.pkg", text: "Text" };

  // ---- Monaco (the editor inside VS Code), loaded on demand from a CDN ----
  const MONACO = "https://cdn.jsdelivr.net/npm/monaco-editor@0.52.2/min";
  let monacoP;
  function loadMonaco() {
    if (monacoP) return monacoP;
    monacoP = new Promise((resolve, reject) => {
      window.MonacoEnvironment = { getWorkerUrl: () => URL.createObjectURL(new Blob(
        [`self.MonacoEnvironment={baseUrl:"${MONACO}/"};importScripts("${MONACO}/vs/base/worker/workerMain.js");`], { type: "text/javascript" })) };
      const s = document.createElement("script");
      s.src = MONACO + "/vs/loader.js";
      s.onload = () => {
        window.require.config({ paths: { vs: MONACO + "/vs" } });
        window.require(["vs/editor/editor.main"], () => { try { setupMonaco(window.monaco); resolve(window.monaco); } catch (e) { reject(e); } }, reject);
      };
      s.onerror = reject;
      document.head.append(s);
      setTimeout(() => reject(new Error("Editor took too long to load")), 20000);
    });
    return monacoP;
  }
  function setupMonaco(m) {
    m.editor.defineTheme("quill", {
      base: "vs-dark", inherit: true,
      rules: [
        { token: "comment", foreground: "7a8299", fontStyle: "italic" },
        { token: "keyword", foreground: "8fb4ff" }, { token: "string", foreground: "9ddf9a" },
        { token: "string.escape", foreground: "ffcf87" }, { token: "number", foreground: "ffcf87" },
        { token: "type", foreground: "7fd8d0" }, { token: "type.identifier", foreground: "7fd8d0" },
        { token: "predefined", foreground: "f5a3c7" }, { token: "variable.self", foreground: "c8a2ff", fontStyle: "italic" },
      ],
      colors: {
        "editor.background": "#12151d", "editorGutter.background": "#12151d",
        "editor.lineHighlightBackground": "#1b1f2a", "editor.lineHighlightBorder": "#00000000",
        "editorLineNumber.foreground": "#495167", "editorLineNumber.activeForeground": "#a6aec2",
        "editor.selectionBackground": "#2c4a86", "editorCursor.foreground": "#9cbcff",
        "editorIndentGuide.background1": "#262b38", "editorWidget.background": "#1a1e29", "editorHoverWidget.background": "#1a1e29",
        "editorHoverWidget.border": "#363d52", "editorSuggestWidget.background": "#1a1e29", "editorSuggestWidget.border": "#363d52",
      },
    });
    m.languages.register({ id: "quill", extensions: [".ql"], aliases: ["Quill"] });
    m.languages.setMonarchTokensProvider("quill", {
      keywords: QKW.split("|"),
      typeKeywords: QTYPES.split("|"),
      builtins: ["print", "len", "range", "hash", "heap_live"],
      tokenizer: {
        root: [
          [/#.*$/, "comment"],
          [/"/, "string", "@string"],
          [/\bself\b/, "variable.self"],
          [/0x[\dA-Fa-f_]+|0b[01_]+/, "number"],
          [/\d[\d_]*\.\d+([eE][-+]?\d+)?/, "number"],
          [/\d[\d_]*/, "number"],
          [/[A-Z]\w*/, "type.identifier"],
          [/[a-z_]\w*/, { cases: { "@keywords": "keyword", "@typeKeywords": "type", "@builtins": "predefined", "@default": "identifier" } }],
          [/->|[=<>!]=|<<|>>>?|[-+*/%&|^~<>=]/, "operator"],
        ],
        string: [
          [/[^\\"]+/, "string"],
          [/\\[nrt0\\"]/, "string.escape"],
          [/\\./, "invalid"],
          [/"/, "string", "@pop"],
        ],
      },
    });
    m.languages.setLanguageConfiguration("quill", {
      comments: { lineComment: "#" },
      brackets: [["(", ")"], ["[", "]"], ["{", "}"]],
      autoClosingPairs: [{ open: "(", close: ")" }, { open: "[", close: "]" }, { open: "{", close: "}" }, { open: '"', close: '"', notIn: ["string", "comment"] }],
      surroundingPairs: [{ open: "(", close: ")" }, { open: "[", close: "]" }, { open: '"', close: '"' }],
      onEnterRules: [{ beforeText: /:\s*(#.*)?$/, action: { indentAction: m.languages.IndentAction.Indent } },
        { beforeText: /^\s*(return|pass|break|continue|throw)\b.*$/, action: { indentAction: m.languages.IndentAction.Outdent } }],
      indentationRules: { increaseIndentPattern: /:\s*(#.*)?$/, decreaseIndentPattern: /^\s*(elif|else|catch|finally)\b/ },
    });
    const words = [...QKW.split("|"), ...QTYPES.split("|"), "print", "len", "range", "List", "Map", "Set", "Array", "Error", "Thread", "Mutex", "init", "toString"];
    m.languages.registerCompletionItemProvider("quill", {
      provideCompletionItems(model, pos) {
        const w = model.getWordUntilPosition(pos);
        const range = { startLineNumber: pos.lineNumber, endLineNumber: pos.lineNumber, startColumn: w.startColumn, endColumn: w.endColumn };
        const seen = new Set(words);
        for (const x of model.getValue().match(/[A-Za-z_]\w{2,}/g) || []) seen.add(x);
        return { suggestions: [...seen].map(label => ({ label, kind: words.includes(label) ? m.languages.CompletionItemKind.Keyword : m.languages.CompletionItemKind.Text, insertText: label, range })) };
      },
    });
  }

  // ---- the Quill engine: a compiler worker (Pyodide + quill.py) and a run worker per program ----
  const engine = (() => {
    let worker = null, ready = null, rev = "", seq = 0;
    const pending = new Map();
    const listeners = new Set();
    let state = "idle";
    const setState = s => { state = s; listeners.forEach(f => f(s)); };
    function start() {
      if (worker) return ready;
      setState("loading");
      worker = new Worker(ENGINE + "compiler-worker.js", { type: "module" });
      ready = new Promise((resolve, reject) => {
        worker.onmessage = e => {
          const d = e.data;
          if (d.ready) { rev = d.rev; setState("ready"); resolve(); return; }
          if (d.failed && d.id === undefined) { setState("failed"); reject(new Error(d.failed)); return; }
          const p = pending.get(d.id); if (!p) return;
          pending.delete(d.id);
          d.failed ? p.reject(new Error(d.failed)) : p.resolve(d);
        };
        worker.onerror = e => { setState("failed"); reject(new Error(e.message || "the compiler could not start")); };
      });
      ready.catch(() => {});
      return ready;
    }
    async function compile(files) {
      await start();
      const id = ++seq;
      return new Promise((resolve, reject) => { pending.set(id, { resolve, reject }); worker.postMessage({ id, files }); });
    }
    function run(ir, stdin, on) {          // on: {out(bytes, fd), done({exit}|{trap}|{failed})}; returns stop()
      const w = new Worker(ENGINE + "run-worker.js");
      let over = false;
      const finish = r => { if (over) return; over = true; w.terminate(); on.done(r); };
      w.onmessage = e => {
        const d = e.data;
        if (d.out) on.out(d.out, d.fd);
        else finish(d);
      };
      w.onerror = e => { e.preventDefault(); finish({ failed: e.message || "the program could not start" }); };
      w.postMessage({ ir, stdin });
      return reason => finish({ stopped: reason || "stopped" });
    }
    return { start, compile, run, get state() { return state; }, get rev() { return rev; }, onState(f) { listeners.add(f); f(state); } };
  })();

  // ---- plain-English help for the errors beginners hit most ----
  const COMPILE_HINTS = [
    [/undefined variable (\w+)/, m => `Quill doesn't know anything called “${m[1]}” here. Check the spelling (capitals matter). A variable only exists inside the block where it was first assigned, so one made inside an if or a loop is gone after it.`],
    [/unknown function (\w+)/, m => `All code lives inside classes, so there are no loose functions. Call a static method through its class, like Main.${m[1]}(...), or an instance method through an object.`],
    [/cannot use (\S+) as (\S+)/, m => `A value of type ${m[1]} was given where ${m[2]} is needed. Quill never converts silently (except int to float): convert it yourself with ${m[2] === "str" ? "str(x)" : m[2] === "int" ? "int(x)" : m[2] === "float" ? "float(x)" : "the right type"}, or change the declared type.`],
    [/variable (\w+) is already defined/, m => `“${m[1]}” already exists in this method. Quill has no shadowing: to change it, assign without a type (${m[1]} = ...), or pick a new name.`],
    [/tabs are not allowed/, () => "Indent with spaces (4 per level is the convention). The editor here inserts spaces when you press Tab."],
    [/inconsistent indentation|expected 'INDENT'|expected 'DEDENT'|unexpected 'INDENT'|unexpected 'DEDENT'/, () => "The lines of one block must start at exactly the same column. Line them up with spaces, and indent once more after every line that ends with a colon."],
    [/program needs: class Main/, () => "Every program starts in class Main, at static def main(). Add those two lines and put your code inside main."],
    [/expected ':'|expected 'COLON'/, () => "Lines that start a block (class, def, if, elif, else, while, for, try, catch, finally) end with a colon."],
    [/operator \+ not supported for str and (int|float|bool)|operator \+ not supported for (int|float|bool) and str/, () => "To join text and a number, turn the number into text first: \"score: \" + str(n). Or pass both to print, which puts a space between them: print(\"score:\", n)."],
    [/operator (\S+) not supported for (\S+) and (\S+)/, m => `The operator ${m[1]} can't combine a ${m[2]} with a ${m[3]}. Convert one side (int(x), float(x), str(x)) so the types match.`],
    [/must return a (\w+)/, m => `This method promises to return a ${m[1]}, but some path through it reaches the end without a return. Make sure every branch ends with return.`],
    [/void method cannot return a value/, () => "This method has no -> type, so it returns nothing. Either remove the value after return, or add -> type to the def line."],
    [/(field|method) (\w+) is (private|protected)/, m => `${m[2]} is ${m[3]}: only ${m[3] === "private" ? "the class that declares it" : "that class and its subclasses"} may use it. Call a public method that does the job instead.`],
    [/must implement abstract method (\S+)/, m => `A class that isn't abstract has to provide every abstract method it inherits. Add a def for ${m[1].split(".").pop()} with exactly the same parameters and return type.`],
    [/does not implement (\S+)/, m => `The class promises an interface but has no ${m[1].split(".").pop()} method. Add it, public, with exactly the interface's signature.`],
    [/different signature than/, () => "An override must take exactly the same parameter types and return the same type as the method it replaces."],
    [/unknown type (\w+)/, m => `There's no type called ${m[1]}. Built-in types are lower case (int, float, bool, str); classes start with a capital letter. Check the spelling.`],
    [/unknown class/, () => "No class with that name exists in this program. Check the spelling and capitals, or bring the module that defines it."],
    [/Mem is raw/, () => "Raw memory is opt-in: put bring unsafe on the very first line of the file."],
    [/cannot tell what this (list|map|set) holds|have no common type/, () => "Quill can't work out the element type from this literal. Declare it, for example xs: List[int] = []"],
    [/unexpected character '"'/, () => "A string was opened with \" but never closed. Every string needs a closing quote on the same line."],
    [/unbalanced brackets/, () => "A bracket was opened but never closed (or closed twice). Count the ( and ) on the line: they must pair up."],
    [/condition must be bool|must be bool/, () => "Conditions must be true or false. Quill has no “truthy” values: write n != 0 or s != null instead of just n or s."],
    [/unexpected|expected/, () => "This is a typing (syntax) mistake: a missing colon, bracket, quote or comma, or a misspelled keyword. The red squiggle shows where Quill got confused; the real mistake is often just before it."],
  ];
  const RUNTIME_HINTS = [
    [/index (-?\d+) out of range \(length (\d+)\)/, m => `You asked for position ${m[1]}, but there are only ${m[2]} elements, numbered 0 to ${Number(m[2]) - 1}.`],
    [/list index out of range/, () => "Positions start at 0, so the last element is at size() - 1. Check the index you used (often a loop goes one step too far)."],
    [/key not found in map/, () => "That key isn't in the map. Check with has(key) first, or use getOr(key, fallback)."],
    [/null pointer dereference/, () => "Something was null when you used it. Fields of a new object start as null until you assign them, so check you created the object (with new) or set the field."],
    [/invalid cast to (\w+)/, m => `The object isn't really a ${m[1]}. Test with instanceof ${m[1]} before casting with as.`],
    [/uncaught exception/, () => "An exception was thrown and nothing caught it. Wrap the call in try / catch to handle it."],
    [/of an empty list/, () => "min() and max() need at least one element. Check isEmpty() first."],
    [/stack overflow/, () => "A method kept calling itself without end. Every recursive method needs a case that returns without calling itself again."],
    [/division by zero/, () => "Dividing an int by 0 has no answer. Check the divisor before you divide."],
  ];
  const hintFrom = (list, msg) => { for (const [re, f] of list) { const m = msg.match(re); if (m) return f(m); } return ""; };

  // ---- terminal: renders program output, including ANSI colours (std.console) ----
  const PAL16 = ["#1b1f2a", "#ff6b81", "#5fd39a", "#f5d76e", "#6ea8ff", "#d58cff", "#5fd3d0", "#d5dbec",
    "#5c657a", "#ff95a5", "#8ef0b8", "#ffe89a", "#9cc4ff", "#e6b3ff", "#94f0ec", "#ffffff"];
  function pal256(n) {
    if (n < 16) return PAL16[n];
    if (n >= 232) { const v = 8 + 10 * (n - 232); return `rgb(${v},${v},${v})`; }
    n -= 16; const s = [0, 95, 135, 175, 215, 255];
    return `rgb(${s[Math.floor(n / 36)]},${s[Math.floor(n / 6) % 6]},${s[n % 6]})`;
  }
  function makeTerminal(con) {
    let block = null, blockFd = 0, line = null, sty = {}, lines = 0, cr = false;
    const dec = { 1: new TextDecoder(), 2: new TextDecoder() };
    let pendingEsc = "";
    function newBlock(fd) {
      block = document.createElement("div"); block.className = "term" + (fd === 2 ? " err" : "");
      con.append(block); blockFd = fd; line = null;
    }
    function ensureLine() {
      if (!line) { line = document.createElement("span"); block.append(line); }
      if (cr) { line.textContent = ""; cr = false; }
    }
    function text(t) {
      if (!t) return;
      ensureLine();
      const keys = Object.keys(sty).filter(k => sty[k] !== undefined);
      if (!keys.length) { line.append(t); return; }
      const s = document.createElement("span");
      let fg = sty.fg, bg = sty.bg;
      if (sty.inv) { [fg, bg] = [bg || "#0f1218", fg || "#e6e9f2"]; }
      if (fg) s.style.color = fg;
      if (bg) s.style.background = bg;
      s.className = [sty.b && "b", sty.d && "d", sty.u && "u"].filter(Boolean).join(" ");
      s.textContent = t; line.append(s);
    }
    function sgr(params) {
      const p = params.length ? params.split(";").map(Number) : [0];
      for (let i = 0; i < p.length; i++) {
        const c = p[i];
        if (c === 0) sty = {};
        else if (c === 1) sty.b = 1; else if (c === 2) sty.d = 1; else if (c === 4) sty.u = 1; else if (c === 7) sty.inv = 1;
        else if (c === 22) { delete sty.b; delete sty.d; } else if (c === 24) delete sty.u; else if (c === 27) delete sty.inv;
        else if (c >= 30 && c <= 37) sty.fg = PAL16[c - 30]; else if (c >= 90 && c <= 97) sty.fg = PAL16[c - 82];
        else if (c >= 40 && c <= 47) sty.bg = PAL16[c - 40]; else if (c >= 100 && c <= 107) sty.bg = PAL16[c - 92];
        else if (c === 39) delete sty.fg; else if (c === 49) delete sty.bg;
        else if ((c === 38 || c === 48) && p[i + 1] === 5) { sty[c === 38 ? "fg" : "bg"] = pal256(p[i + 2] | 0); i += 2; }
        else if ((c === 38 || c === 48) && p[i + 1] === 2) { sty[c === 38 ? "fg" : "bg"] = `rgb(${p[i + 2] | 0},${p[i + 3] | 0},${p[i + 4] | 0})`; i += 4; }
      }
    }
    function write(bytes, fd) {
      if (!block || fd !== blockFd) newBlock(fd);
      let s = pendingEsc + dec[fd === 2 ? 2 : 1].decode(bytes, { stream: true });
      pendingEsc = "";
      let i = 0, start = 0;
      while (i < s.length) {
        const ch = s[i];
        if (ch === "\x1b") {
          text(s.slice(start, i));
          const m = /^\x1b\[([?\d;]*)([A-Za-z])/.exec(s.slice(i, i + 32));
          if (!m) {
            if (s.length - i < 32 && !/[A-Za-z]/.test(s.slice(i + 2))) { pendingEsc = s.slice(i); return; }
            i++; start = i; continue;
          }
          const [all, par, cmd] = m;
          if (cmd === "m") sgr(par);
          else if (cmd === "J" && (par === "2" || par === "3")) { con.querySelectorAll(".term").forEach(t => t.remove()); newBlock(fd); lines = 0; }
          else if (cmd === "K") { ensureLine(); line.textContent = ""; }
          // cursor movement (H, A..D), cursor show/hide and the alternate screen are ignored
          i += all.length; start = i; continue;
        }
        if (ch === "\n") {
          text(s.slice(start, i)); ensureLine(); line.append("\n"); line = null; lines++;
          if (lines > 4000 && block.firstChild) { block.firstChild.remove(); }
          start = i + 1;
        } else if (ch === "\r" && s[i + 1] !== "\n") { text(s.slice(start, i)); cr = true; start = i + 1; }
        else if (ch === "\r") { text(s.slice(start, i)); start = i + 1; }
        i++;
      }
      text(s.slice(start));
      con.scrollTop = con.scrollHeight;
    }
    return { write, textOf: fd => [...con.querySelectorAll(fd === 2 ? ".term.err" : ".term:not(.err)")].map(t => t.textContent).join("") };
  }

  // ---- modules: <textarea class="code" data-lang="quill" data-module="util/text.ql"> are part of every run on the page ----
  const modules = new Map();     // file name -> () => current text

  // ---- live Quill blocks ----
  let uid = 0;
  function makeLive(ta, wrap, bar, code) {
    const id = ++uid;
    const moduleName = ta.dataset.module || "";
    const runnable = ta.hasAttribute("data-run");
    const wantsInput = ta.dataset.stdin !== undefined || /\b(readLine|ask)\s*\(/.test(code);
    const showIR = ta.hasAttribute("data-ir");
    const timeoutMs = Number(ta.dataset.timeout || 15000);
    wrap.classList.add("is-live");

    const copy = bar.querySelector(".copy");
    const reset = document.createElement("button"); reset.textContent = "Reset"; reset.title = "Put the original code back";
    bar.insertBefore(reset, copy);
    let runBtn = null;
    if (runnable) {
      runBtn = document.createElement("button"); runBtn.className = "run"; runBtn.innerHTML = "▶ Run";
      runBtn.title = "Compile and run (Ctrl + Enter)";
      bar.insertBefore(runBtn, reset);
    }

    const host = document.createElement("div"); host.className = "editor-host";
    const lines = code.split("\n").length;
    host.style.height = Math.min(600, lines * 22 + 26) + "px";
    const pre = document.createElement("pre"); pre.className = "editor-placeholder";
    pre.innerHTML = `<code>${highlight(code, "quill")}</code>`;
    host.append(pre);
    wrap.append(host);

    const state = { editor: null, model: null, monaco: null, fallback: null, stop: null, runId: 0, checkTimer: 0 };
    const getValue = () => state.editor ? state.editor.getValue() : state.fallback ? state.fallback.value : code;
    const setValue = v => { if (state.editor) state.editor.setValue(v); else if (state.fallback) state.fallback.value = v; };
    if (moduleName) modules.set(moduleName, getValue);

    // output panes
    let con = null, status = null, input = null, irPre = null;
    if (runnable) {
      const out = document.createElement("div"); out.className = "output";
      if (wantsInput) {
        const ip = document.createElement("div"); ip.className = "pane input-pane";
        ip.innerHTML = `<div class="pane-head"><span>Input</span><span class="note">what the program reads, one line per row</span></div>`;
        input = document.createElement("textarea"); input.spellcheck = false; input.setAttribute("aria-label", "Program input");
        input.value = (ta.dataset.stdin || "").replace(/\\n/g, "\n");
        input.rows = Math.max(2, Math.min(8, input.value.split("\n").length));
        ip.append(input); out.append(ip);
      }
      const conPane = document.createElement("div"); conPane.className = "pane console-pane";
      conPane.innerHTML = `<div class="pane-head"><span>Output</span><span class="status"></span><span class="spacer"></span><button class="clear" type="button">Clear</button></div><div class="console" role="log" aria-live="polite"></div>`;
      con = conPane.querySelector(".console"); status = conPane.querySelector(".status");
      out.append(conPane);
      if (showIR) {
        const irPane = document.createElement("div"); irPane.className = "pane ir-pane";
        irPane.innerHTML = `<div class="pane-head"><span>LLVM IR for your classes</span><span class="spacer"></span></div>`;
        irPre = document.createElement("pre"); irPre.textContent = "Press ▶ Run to see the IR the compiler generates.";
        irPane.append(irPre); out.append(irPane);
      }
      wrap.append(out);
      conPane.querySelector(".clear").onclick = () => { con.innerHTML = ""; };
    }
    const empty = () => { con.innerHTML = `<div class="empty">Press <b>▶ Run</b> (or <kbd>Ctrl</kbd> + <kbd>Enter</kbd>) to compile and run this program. Whatever it prints appears here.</div>`; };
    if (con) empty();
    const note = (cls, text, hint, tag) => {
      const ln = document.createElement("div"); ln.className = "ln " + cls;
      if (tag) { const t = document.createElement("span"); t.className = "tag"; t.textContent = tag; ln.append(t); }
      const body = document.createElement("span"); body.className = "txt"; body.textContent = text; ln.append(body);
      if (hint) { const h = document.createElement("span"); h.className = "hint"; h.textContent = "💡 " + hint; ln.append(h); }
      con.append(ln); con.scrollTop = con.scrollHeight;
    };
    const setStatus = (text, cls) => { if (status) { status.textContent = text; status.className = "status " + (cls || ""); } };

    function files() {
      const f = {};
      for (const [name, get] of modules) if (name !== moduleName) f[name] = get();
      if (moduleName) f[moduleName] = getValue();
      if (runnable) f["main.ql"] = getValue();
      return f;
    }

    // live checking as you type: compile only, and show errors in the editor
    let decos = [];
    function markers(err) {
      const m = state.monaco; if (!m || !state.model) return;
      const list = [];
      if (err && (err.file === (moduleName || "main.ql")) && err.line > 0 && err.line <= state.model.getLineCount()) {
        list.push({ startLineNumber: err.line, endLineNumber: err.line, startColumn: state.model.getLineFirstNonWhitespaceColumn(err.line) || 1,
          endColumn: state.model.getLineMaxColumn(err.line), message: err.msg, severity: m.MarkerSeverity.Error, source: "quill" });
      }
      m.editor.setModelMarkers(state.model, "quill", list);
      decos = state.editor.deltaDecorations(decos, list.length ? [{ range: new m.Range(err.line, 1, err.line, 1), options: { isWholeLine: true, className: "err-line" } }] : []);
    }
    function scheduleCheck() {
      if (!state.monaco || engine.state !== "ready" || (!runnable && !moduleName)) return;
      clearTimeout(state.checkTimer);
      state.checkTimer = setTimeout(async () => {
        if (!runnable) return;               // modules are checked when a program on the page runs
        try {
          const r = await engine.compile(files());
          markers(r.error);
          if (!state.stop) setStatus(r.error ? "✖ error on line " + r.error.line : "✓ compiles", r.error ? "bad" : "good");
        } catch { /* the compiler went away; Run will report it */ }
      }, 700);
    }

    function irFor(ir, src) {
      const names = new Set();
      for (const s of Object.values(src)) for (const m of s.matchAll(/^(?:abstract\s+)?class\s+(\w+)/gm)) names.add(m[1]);
      const out = [];
      const re = /^define [^\n]*@"?([\w\[\], .]+?)"?\([^\n]*\{\n[\s\S]*?^\}$/gm;
      for (const m of ir.matchAll(re)) {
        const cls = m[1].split(".")[0];
        if (names.has(cls)) out.push(m[0]);
      }
      return out.join("\n\n") || "(no functions from your classes)";
    }

    async function run() {
      if (state.stop) { state.stop("stopped"); return; }
      const myRun = ++state.runId;
      con.innerHTML = "";
      runBtn.disabled = true;
      const src = files();
      setStatus(engine.state === "ready" ? "compiling…" : "loading the Quill compiler…", "run");
      let r;
      try { r = await engine.compile(src); }
      catch (e) {
        runBtn.disabled = false; setStatus("✖ compiler unavailable", "bad");
        note("error", "The Quill compiler could not load: " + e.message, "It is downloaded the first time you press Run (about 10 MB, then cached). Check your internet connection and refresh the page.", "offline");
        return;
      }
      if (myRun !== state.runId) return;
      runBtn.disabled = false;
      markers(r.error);
      if (r.warnings && r.warnings.trim()) note("warn", r.warnings.trim(), "", "warning");
      if (r.error) {
        const where = r.error.line ? `${r.error.file !== "main.ql" ? r.error.file + " " : ""}line ${r.error.line}: ` : "";
        note("error", where + r.error.msg, hintFrom(COMPILE_HINTS, r.error.msg), "compile error");
        setStatus("✖ did not compile", "bad");
        return;
      }
      if (irPre) irPre.innerHTML = highlight(irFor(r.ir, src), "ir");
      const term = makeTerminal(con);
      const stdin = input ? input.value + (input.value && !input.value.endsWith("\n") ? "\n" : "") : "";
      setStatus("running…", "run");
      runBtn.classList.remove("pulse");
      runBtn.textContent = "■ Stop"; runBtn.classList.add("stop"); runBtn.title = "Stop the program";
      const t1 = performance.now();
      let printed = false;
      const timer = setTimeout(() => state.stop && state.stop("timeout"), timeoutMs);
      state.stop = engine.run(r.ir, stdin, {
        out(bytes, fd) { printed = true; term.write(bytes, fd); },
        done(res) {
          clearTimeout(timer);
          state.stop = null;
          runBtn.textContent = "↻ Run again"; runBtn.classList.remove("stop"); runBtn.title = "Compile and run (Ctrl + Enter)";
          const ms = Math.round(performance.now() - t1);
          const err = term.textOf(2);
          if (res.stopped === "timeout") {
            note("warn", `Stopped after ${timeoutMs / 1000} seconds.`, "Is there a loop whose condition never becomes false? Make sure the loop variable moves towards the end.", "timeout");
            setStatus("■ stopped", "bad"); return;
          }
          if (res.stopped) { note("note", "Stopped."); setStatus("■ stopped", "bad"); return; }
          if (res.trap) {
            note("error", res.trap, hintFrom(RUNTIME_HINTS, res.trap), "crashed");
            setStatus("✖ crashed", "bad"); return;
          }
          if (res.failed) {
            note("error", res.failed, /does not provide/.test(res.failed) ? "This example needs something only a real computer has (C code or the operating system). Install Quill to run it: see Lesson 1." : "", "engine");
            setStatus("✖ could not run", "bad"); return;
          }
          const code = res.exit;
          if (err.trim()) { const h = hintFrom(RUNTIME_HINTS, err); if (h) note("note", "💡 " + h); }
          if (code !== 0) note("note", `The program exited with status ${code}.`);
          else if (!printed) note("note", "The program ran, but printed nothing. Use print(something) to see a value.");
          setStatus(code === 0 ? `✓ exit 0 · ${ms < 1 ? "<1" : ms} ms` : `exit ${code}`, code === 0 ? "good" : "bad");
        },
      });
    }
    if (runBtn) runBtn.onclick = run;

    const changed = () => { if (runBtn && !state.stop) runBtn.classList.add("pulse"); scheduleCheck(); };
    reset.onclick = () => { setValue(code); if (con) { empty(); setStatus(""); runBtn.innerHTML = "▶ Run"; runBtn.classList.remove("pulse"); } markers(null); };
    copy.onclick = () => navigator.clipboard && navigator.clipboard.writeText(getValue()).then(() => { copy.textContent = "Copied"; setTimeout(() => copy.textContent = "Copy", 1200); });

    function fallbackEditor() {
      const ed = document.createElement("textarea"); ed.className = "fallback"; ed.value = code; ed.spellcheck = false;
      ed.setAttribute("aria-label", "Editable Quill code");
      ed.addEventListener("input", changed);
      ed.addEventListener("keydown", e => {
        if (e.key === "Tab" && !e.shiftKey) { e.preventDefault(); ed.setRangeText("    ", ed.selectionStart, ed.selectionEnd, "end"); }
        else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); if (runBtn) run(); }
        else if (e.key === "Enter") {
          const before = ed.value.slice(0, ed.selectionStart);
          const cur = before.slice(before.lastIndexOf("\n") + 1);
          let ind = cur.match(/^ */)[0];
          if (/:\s*(#.*)?$/.test(cur)) ind += "    ";
          e.preventDefault(); ed.setRangeText("\n" + ind, ed.selectionStart, ed.selectionEnd, "end");
        }
      });
      host.replaceChildren(ed); host.style.height = ""; ed.style.height = Math.min(600, lines * 22 + 30) + "px";
      state.fallback = ed;
    }

    function mount() {
      engine.start().catch(() => {});        // warm the compiler while the reader looks at the code
      loadMonaco().then(m => {
        state.monaco = m;
        state.model = m.editor.createModel(code, "quill", m.Uri.parse(`file:///${id}/${moduleName || "main.ql"}`));
        state.model.updateOptions({ tabSize: 4, insertSpaces: true });
        host.replaceChildren();
        const ed = m.editor.create(host, {
          model: state.model, theme: "quill", fontSize: 14, lineHeight: 22,
          fontFamily: 'ui-monospace, "SF Mono", "Cascadia Code", Menlo, Consolas, monospace', fontLigatures: false,
          minimap: { enabled: false }, scrollBeyondLastLine: false, automaticLayout: true, tabSize: 4, insertSpaces: true, detectIndentation: false,
          wordWrap: "on", padding: { top: 12, bottom: 12 }, lineNumbersMinChars: 3, folding: false, glyphMargin: false, lineDecorationsWidth: 8,
          overviewRulerLanes: 0, overviewRulerBorder: false, hideCursorInOverviewRuler: true, renderLineHighlightOnlyWhenFocus: true,
          scrollbar: { alwaysConsumeMouseWheel: false, verticalScrollbarSize: 10, horizontalScrollbarSize: 10, useShadows: false },
          fixedOverflowWidgets: true, contextmenu: false, stickyScroll: { enabled: false }, bracketPairColorization: { enabled: true },
          guides: { indentation: true, bracketPairs: false }, occurrencesHighlight: "off", selectionHighlight: false,
          quickSuggestionsDelay: 300, suggest: { preview: false }, ariaLabel: "Quill code editor",
        });
        state.editor = ed;
        if (runBtn) ed.addCommand(m.KeyMod.CtrlCmd | m.KeyCode.Enter, run);
        const fit = () => { host.style.height = Math.min(600, ed.getContentHeight()) + "px"; };
        ed.onDidContentSizeChange(fit); fit();
        ed.onDidChangeModelContent(changed);
      }).catch(fallbackEditor);
    }
    // Build editors only as they approach the screen, so long lessons stay fast.
    if ("IntersectionObserver" in window) {
      const io = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) { io.disconnect(); mount(); } }, { rootMargin: "800px 0px" });
      io.observe(wrap);
    } else mount();
  }

  function upgradeCode() {
    document.querySelectorAll("textarea.code").forEach(ta => {
      const lang = ta.dataset.lang || "quill";
      const code = ta.value.replace(/^\n/, "").replace(/\s+$/, "");
      const wrap = document.createElement("div");
      wrap.className = "codeblock lang-" + lang;
      const barEl = document.createElement("div"); barEl.className = "codebar";
      const file = ta.dataset.module || ta.dataset.file || "";
      barEl.innerHTML = `<span class="lang">${esc(LANG_NAME[lang] || lang)}</span>${file ? `<span class="${ta.dataset.module ? "module-name" : "file"}">${esc(file)}</span>` : ""}<span class="spacer"></span>`;
      const copy = document.createElement("button"); copy.textContent = "Copy"; copy.className = "copy";
      barEl.append(copy); wrap.append(barEl);
      ta.replaceWith(wrap);
      if (lang === "quill" && (ta.hasAttribute("data-run") || ta.dataset.module)) makeLive(ta, wrap, barEl, code);
      else {
        const pre = document.createElement("pre"); const c = document.createElement("code");
        c.innerHTML = highlight(code, lang); pre.append(c); wrap.append(pre);
        copy.onclick = () => navigator.clipboard && navigator.clipboard.writeText(code).then(() => { copy.textContent = "Copied"; setTimeout(() => copy.textContent = "Copy", 1200); });
      }
    });
  }

  if (isHome) renderHome(); else renderLesson();
  upgradeCode();
  upgradeQuizzes();
})();
