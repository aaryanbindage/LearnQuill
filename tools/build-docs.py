#!/usr/bin/env python3
"""Builds docs.html: the Quill standards, the package layout, and a reference for
the standard library generated from the compiler's own std/ sources.

    python3 tools/build-docs.py [path to the quill repository]   (default: $QUILL or ~/quill)

The standard library part is read from std/*.ql with Quill's parser: every public
class and method, with the `#` comment above it. Methods whose comment starts with
"internal:" are left out. Run it again whenever std/ changes.
"""
import html
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
QUILL = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else os.environ.get("QUILL", os.path.expanduser("~/quill")))
sys.path.insert(0, QUILL)
import quill as Q  # noqa: E402

e = html.escape


def code(src, run=False, lang="quill", extra=""):
    """A code block; run=True makes it runnable on the page (and checked by check-lessons.js)."""
    attrs = f' data-lang="{lang}"' + (" data-run" if run else "") + extra
    return f'<textarea class="code"{attrs}>\n{e(src.strip(), quote=False)}\n</textarea>\n'


def table(head, rows):
    """A table that becomes one card per row on a phone (see table.stack in course.css)."""
    out = '<table class="stack">\n<tr>' + "".join(f"<th>{h}</th>" for h in head) + "</tr>\n"
    for r in rows:
        out += "<tr>" + "".join(f'<td data-label="{e(re.sub("<[^>]+>", "", h))}">{c}</td>' for h, c in zip(head, r)) + "</tr>\n"
    return out + "</table>\n"


def c(s):
    return f"<code>{e(s)}</code>"


# ───────────────────────── reading std/ ─────────────────────────

def read_module(path):
    src = open(path, encoding="utf-8").read()
    lines = src.splitlines()
    header, bring = [], None
    for l in lines:
        if not l.startswith("#"):
            break
        t = l[1:].strip()
        if bring is None and t.startswith("bring "):
            bring = t
            continue
        header.append(t)
    paras, cur = [], []
    for t in header:
        if t:
            cur.append(t)
        elif cur:
            paras.append(cur)
            cur = []
    if cur:
        paras.append(cur)
    p = Q.Parser(Q.lex(src))
    decls = p.program()

    def doc(line):
        d, i = [], line - 2
        while i >= 0 and lines[i].strip().startswith("#"):
            t = lines[i].strip()[1:].strip()
            if t.startswith("----"):
                break
            d.insert(0, t)
            i -= 1
        return " ".join(d)

    classes = []
    for cl in decls:
        methods = []
        for m in cl.methods:
            if m.access == "private" or m.name == "deinit":
                continue
            d = doc(m.line)
            if d.lower().startswith("internal:"):
                continue
            methods.append(dict(name=m.name, static=m.static, params=[(n, t) for n, t in m.params if n != "self"],
                                ret=m.ret, doc=d))
        fields = [(f.name, f.type) for f in cl.fields if f.access != "private"]
        if not methods and not fields:
            continue
        classes.append(dict(name=cl.name, supers=cl.supers, tparams=cl.tparams, doc=doc(cl.line),
                            fields=fields, methods=methods))
    return dict(bring=bring, paras=paras, classes=classes)


def sig(cls, m, receiver=None):
    """How a call is written, and what it returns: (Math.sqrt(x: float), float),
    or (new Canvas(width: int, height: int), Canvas)."""
    params = ", ".join(f"{n}: {t}" for n, t in m["params"])
    if m["name"] == "init":
        return f"new {cls}({params})", cls
    ret = "" if m["ret"] in ("void", None) else m["ret"]
    who = receiver if receiver else (cls if m["static"] else cls[0].lower() + cls[1:])
    return f"{who}.{m['name']}({params})", ret


def linkify(text):
    """Comments use `code` in backticks."""
    return re.sub(r"`([^`]+)`", lambda m: c(m.group(1)), e(text))


def hyphen(text):
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")


# ───────────────────────── the page ─────────────────────────

STD_ORDER = ["math", "random", "stats", "text", "console", "art", "encoding", "hash", "cipher", "crypto",
             "web", "native", "unsafe", "bare"]
STD_GROUPS = [("Numbers and data", ["math", "random", "stats"]),
              ("Text and the terminal", ["text", "console", "art"]),
              ("Bytes, hashing and encryption", ["encoding", "hash", "cipher", "crypto"]),
              ("Web, native code and the machine", ["web", "native", "unsafe", "bare"])]


def standards():
    out = ['<h2 id="standards">Part 1: The Quill standards</h2>',
           "<p>These are the official standards for writing Quill. Some are <strong>rules</strong>: "
           "the compiler enforces them, so code that breaks them does not compile. The rest are "
           "<strong>conventions</strong>: the standard library, the course and the tools all follow them. "
           "Follow them too, so that Quill code reads the same wherever you find it.</p>"]
    out.append('<h3 id="rules">Rules the compiler enforces</h3>')
    out.append(table(["Rule", "What happens otherwise"], [
        ["Source files end in " + c(".ql") + " and are UTF-8 text.", c("bring") + " only finds " + c(".ql") + " files."],
        ["Indent with spaces. Tabs are not allowed.", c("tabs are not allowed; indent with spaces")],
        ["Everything lives in a class: there are no top-level functions or variables.",
         "A " + c("def") + " outside a class is a syntax error."],
        ["A program has " + c("class Main") + " with " + c("static def main()") + ". It returns nothing, or an "
         + c("int") + " that becomes the exit code.", c("program needs: class Main with 'static def main()'")],
        [c("bring") + ", " + c("use") + " and " + c("native") + " lines are top level, outside every class and namespace.",
         c("`bring` goes at the top of the file, not inside a namespace")],
        ["Only files that start with " + c("bring unsafe") + " may use " + c("Mem") + ".",
         c("Mem is raw, unchecked memory: add `bring unsafe` ...")],
        ["Variables are block scoped, and a name already visible cannot be declared again (no shadowing).",
         "A compile error naming the earlier declaration."],
        ["A class name is defined once per program, counting its namespace: " + c("geo.Point") + " and "
         + c("solid.Point") + " are different.", c("class geo.Point is already defined in ...")],
        ["A package name uses letters, digits and " + c("_") + ", and every " + c("quill.pkg") + " has a "
         + c("version X.Y.Z") + ".", "The package manager refuses the manifest."],
    ]))

    out.append('<h3 id="naming">Naming</h3>')
    out.append(table(["What", "Style", "Examples"], [
        ["Classes and interfaces", "PascalCase, nouns", c("Canvas") + ", " + c("Base64") + ", " + c("NotFound")],
        ["Methods", "camelCase, verbs", c("toString") + ", " + c("sha256Hex") + ", " + c("fillRect")],
        ["Fields, variables and parameters", "camelCase", c("heapSize") + ", " + c("center") + ", " + c("nick")],
        ["Constants", "A static method with no parameters, camelCase", c("Math.pi()") + ", " + c("Console.red()")],
        ["Fixed hardware sizes", "UPPER_CASE static methods (the only use of upper case)", c("Screen.WIDTH()")],
        ["Type parameters", "One capital letter", c("Box[T]") + ", " + c("Map[K, V]")],
        ["Namespaces", "lowercase, short, nouns", c("geo") + ", " + c("app.models")],
        ["Modules (files)", "lowercase; digits and " + c("_") + " allowed", c("shapes.ql") + ", " + c("util/text.ql")],
        ["Packages", "lowercase, the same as their main module", c("package shapes") + " → " + c("src/shapes.ql")],
        ["Names starting with " + c("__"), "Reserved for the compiler's built-ins. Never use them.",
         c("__Str") + ", " + c("__write")],
    ]))
    out.append("<p>Method names follow a few patterns, so a reader can guess what a method does:</p>")
    out.append(table(["Pattern", "Meaning", "Examples"], [
        [c("isX") + ", " + c("hasX"), "Returns a " + c("bool") + " and changes nothing", c("isEmpty()") + ", " + c("has(k)") + ", " + c("isPrime(n)")],
        [c("toX"), "Converts to another type", c("toString()") + ", " + c("toHex()") + ", " + c("toList()")],
        [c("fromX") + ", " + c("of"), "A static method that builds a value from something else", c("Text.fromBytes(bs)") + ", " + c("Buffer.of(bytes)")],
        [c("xWith"), "The same as " + c("x") + ", with one more setting", c("encrypt") + " / " + c("encryptWith") + ", " + c("render") + " / " + c("renderWith")],
        [c("iX"), "The " + c("int") + " version of a " + c("float") + " function", c("Math.iabs") + ", " + c("Stats.imean")],
        [c("sorted()") + " vs " + c("sort()"), "A past participle returns a new value; the verb changes the object in place", c("xs.sorted()") + ", " + c("xs.sort()")],
    ]))

    out.append('<h3 id="layout">Laying out a file</h3>')
    out.append("<p>A file reads from the outside in: what it is, what it needs, then its classes. Put "
               + c("Main") + " last, so the program's entry point is easy to find.</p>")
    out.append("<ol><li>A header comment: for a module others " + c("bring") + ", its first line is the " + c("bring")
               + " line, then a paragraph on what the module is for.</li>"
               "<li>" + c("bring") + " lines, standard library first, then packages, then your own modules.</li>"
               "<li>" + c("use") + " lines.</li><li>" + c("native") + " directives, if any.</li>"
               "<li>Namespaces and classes, the most important first.</li><li>" + c("class Main") + ", last.</li></ol>")
    out.append("<p>Within a class, list fields first, then " + c("init") + ", then the other public methods, then "
               + c("private") + " helpers. Within that order, put static methods before instance methods.</p>")
    out.append(code('''
# A small inventory, written to the Quill standards.
bring std.math

namespace shop:
    # something that can be sold
    class Item:
        name: str
        cents: int
        private stock: int

        def init(self, name: str, cents: int, stock: int):
            self.name = name
            self.cents = cents
            self.stock = stock

        # whether at least n can be sold right now
        def hasStock(self, n: int) -> bool:
            return self.stock >= n

        # take n out of stock; throws when there are not enough
        def take(self, n: int):
            if not self.hasStock(n):
                throw new OutOfStock(self.name)
            self.stock = self.stock - n

        def toString(self) -> str:
            return self.name + " $" + Item.money(self.cents)

        private static def money(cents: int) -> str:
            return str(cents / 100) + "." + str(cents % 100).padLeft(2, "0")

    class OutOfStock < Error:
        def init(self, what: str):
            super.init("take: not enough " + what)

class Main:
    static def main():
        pen = new shop.Item("pen", 250, 3)
        print(pen)
        pen.take(2)
        try:
            pen.take(2)
        catch shop.OutOfStock as err:
            print(err.message)
        print("half price, rounded up:", Math.iclamp(pen.cents / 2 + pen.cents % 2, 0, 1000))
''', run=True))

    out.append('<h3 id="formatting">Formatting</h3>')
    out.append("<ul>"
               "<li>Indent with <strong>4 spaces</strong>. The compiler accepts any width as long as it is consistent, but 4 is the standard.</li>"
               "<li>A blank line between methods and between classes. No blank line straight after a " + c(":") + ".</li>"
               "<li>Spaces around binary operators and " + c("=") + ", after commas, and after the " + c(":") + " of a type: "
               + c("x: int = a + b") + ", " + c("def f(self, a: int) -> str:") + ".</li>"
               "<li>No space before the brackets of a call or an index: " + c("f(x)") + ", " + c("xs[i]") + ", " + c("List[int]") + ".</li>"
               "<li>Keep lines under 100 characters. Break long calls inside brackets, where newlines are ignored.</li>"
               "<li>Write a one-line body on its own line, except for very short " + c("if") + " guards.</li>"
               "<li>Use " + c("LF") + " line endings in the repository (" + c("CRLF") + " also compiles).</li>"
               "</ul>")

    out.append('<h3 id="comments">Comments and documentation</h3>')
    out.append("<ul>"
               "<li>Put a " + c("#") + " comment directly above every public class and method that is not obvious "
               "from its name. Say what it gives back and when it throws, not how it works. The reference in "
               "<a href=\"#stdlib\">Part 3</a> is generated from exactly these comments.</li>"
               "<li>Start helper comments with " + c("internal:") + " to keep them out of generated documentation, "
               "or better, make the helper " + c("private") + ".</li>"
               "<li>Comments are lowercase phrases, like the standard library's: "
               + c("# the smaller of two ints") + ". Use full sentences for longer explanations.</li>"
               "<li>Put code in backticks: " + c("# the same as `len`") + ".</li>"
               "</ul>")

    out.append('<h3 id="design">Classes and visibility</h3>')
    out.append("<ul>"
               "<li>Members are " + c("public") + " unless marked. Make every field and helper that callers should "
               "not touch " + c("private") + ", and use " + c("protected") + " only for what subclasses need.</li>"
               "<li>Put shared behaviour behind an " + c("interface") + " or an " + c("abstract class") + ", and accept the "
               "interface in parameters: " + c("def total(all: List[Shape])") + ".</li>"
               "<li>A class whose methods are all static is a namespace of functions, like " + c("Math") + " or "
               + c("Hex") + ". Give it a noun name and no fields.</li>"
               "<li>Group the classes of a larger program or a library in a " + c("namespace") + ", so its names "
               "cannot clash with the code that brings it.</li>"
               "<li>Hold back-references (a child pointing to its parent, an observer list) " + c("weak")
               + ", so reference counting can free them.</li>"
               "</ul>")

    out.append('<h3 id="protocols">Methods the compiler looks for</h3>')
    out.append("<p>Some method names have a meaning to the compiler. Use them with exactly these signatures:</p>")
    out.append(table(["Method", "Used by"], [
        [c("def init(self, ...)"), c("new X(...)") + ". Call " + c("super.init(...)") + " yourself in a subclass."],
        [c("def deinit(self)"), "Runs when the last strong reference goes away."],
        [c("def toString(self) -> str"), c("print(x)") + " and " + c("str(x)") + "."],
        [c("def compareTo(self, other: X) -> int"), c("sort()") + ", " + c("sorted()") + ", " + c("min()") + " and " + c("max()") + " on " + c("List[X]") + "."],
        [c("def size(self) -> int") + " and " + c("def get(self, i: int) -> T"), c("for x in obj") + ", " + c("obj[i]") + " and " + c("len(obj)") + "."],
        [c("def set(self, i: int, v: T)"), c("obj[i] = v") + "."],
        [c("static def main()"), "The entry point, in " + c("class Main") + "."],
    ]))

    out.append('<h3 id="errors">Errors</h3>')
    out.append("<ul>"
               "<li>Throw " + c("Error") + ", or a subclass of it named for what went wrong (" + c("NotFound") + ", "
               + c("OutOfStock") + "). Any object can be thrown, but catching " + c("Error") + " then misses it.</li>"
               "<li>Write messages as " + c("\"who: what went wrong\"") + ", like the standard library: "
               + c("\"clamp: lo is greater than hi\"") + ".</li>"
               "<li>Throw for mistakes a caller can recover from. A bad index or a " + c("null") + " already stops "
               "the program with a clear message, so don't check for those just to throw.</li>"
               "<li>Catch the most specific class first, and only where you can do something useful.</li>"
               "</ul>")
    out.append("<p>Exit codes are part of the standard, so scripts can rely on them:</p>")
    out.append(table(["Exit code", "Meaning"], [
        ["0", "Success."],
        ["What " + c("main") + " returns", "If " + c("main") + " returns an " + c("int") + "."],
        ["1", "A compile error, a runtime error (bad index, missing key, " + c("null") + "), or an uncaught exception."],
        ["2", "The C toolchain failed, an option is not available, or a " + c(".qlrc") + " is invalid."],
        ["128 + n", c("quill run") + " was stopped by signal n (130 for Ctrl+C). The program is stopped with it."],
    ]))

    out.append('<h3 id="quality">Testing and releasing</h3>')
    out.append("<ul>"
               "<li>A test program prints one line per check, starting " + c("ok  ") + " or " + c("FAIL") + ", and "
               "compares " + c("heap_live()") + " before and after to catch leaks.</li>"
               "<li>Run tests with " + c("quill run --check") + " (the memory checker) as well as normally.</li>"
               "<li>Version packages with semantic versioning: " + c("MAJOR.MINOR.PATCH") + ". Below 1.0, the minor "
               "version is the compatibility line. Release by tagging the commit " + c("vX.Y.Z") + ".</li>"
               "<li>Commit " + c("quill.lock") + ". Never commit " + c(".quill/") + ", " + c("build/") + " or " + c("dist/") + ".</li>"
               "<li>Every package has a README and a LICENSE.</li>"
               "</ul>")
    return "\n".join(out)


def packages():
    out = ['<h2 id="packages">Part 2: Projects, packages and directories</h2>',
           "<p>A <strong>module</strong> is one " + c(".ql") + " file. A <strong>package</strong> is a folder with a "
           + c("quill.pkg") + " manifest, and is what " + c("quill new") + " creates. Here is the standard layout of each kind of "
           "project, and every file and folder the tools read or write.</p>"]
    out.append('<h3 id="layouts">Standard layouts</h3>')
    out.append("<div><p><strong>A program</strong>: " + c("quill new hello") + "</p>" + code('''
hello/
├── quill.pkg         package, version, source, start
├── quill.lock        exact dependency versions (commit it)
├── .gitignore        .quill/ and build/
├── .qlrc             optional: settings for this project
├── src/
│   ├── main.ql       the start module, with class Main
│   └── util/
│       └── text.ql   bring util.text
├── tests/            test programs (quill run tests/x.ql)
├── build/            quill build output (ignored)
└── .quill/deps/      installed dependencies (ignored)
''', lang="text") + "</div>")
    out.append("<div><p><strong>A library</strong>: " + c("quill new --lib greeter") + "</p>" + code('''
greeter/
├── quill.pkg         no start line
├── README.md
├── LICENSE
└── src/
    ├── greeter.ql    bring greeter loads this
    └── greeter/
        └── format.ql bring greeter.format
''', lang="text") + "<p><strong>A website</strong>: " + c("quill web new site") + "</p>" + code('''
site/
├── quill.pkg         start site
├── src/
│   ├── site.ql       builds the pages (std.web)
│   └── layout.ql
├── static/           copied as is: app.js, style.css, icon.png
└── dist/             quill web build output (ignored)
''', lang="text") + "</div>")

    out.append('<h3 id="manifest">The manifest: quill.pkg</h3>')
    out.append("<p>One statement per line. " + c("#") + " starts a comment, and " + c('"double quotes"') + " keep spaces.</p>")
    out.append(code('''
package shapes
version 1.0.3
about Circles, squares and friends
source src
start main

needs mathx 1.0 at git https://example.com/mathx.git
needs textkit 0.4 at path ../textkit
needs fastmap =2.1.0 at git https://example.com/fastmap.git branch stable
''', lang="text"))
    out.append(table(["Line", "Meaning"], [
        [c("package NAME"), "Required. Letters, digits and " + c("_") + "; it is the name used in " + c("bring") + "."],
        [c("version X.Y.Z"), "Required."],
        [c("about TEXT"), "One line describing the package."],
        [c("source DIR"), "Where the " + c(".ql") + " files are. The default is " + c("src") + "."],
        [c("start MODULE"), "The module with " + c("Main") + ", run by " + c("quill run") + " with no file. Leave it out for a library."],
        [c("needs NAME [CONSTRAINT] at SOURCE"), "A dependency."],
    ]))
    out.append(table(["Constraint", "Accepts"], [
        [c("1.4"), "1.4.0 or newer, but still 1.x"],
        [c("0.4"), "0.4.x only (below 1.0, the minor version is the compatibility line)"],
        [c("=1.4.2"), "exactly 1.4.2"],
        [c("1.2..2.0"), "from 1.2.0 up to, but not including, 2.0.0"],
        [c("any") + ", or nothing", "every version"],
    ]))
    out.append(table(["Source", "Meaning"], [
        [c("at path DIR"), "A folder, relative to the manifest. Used live, never copied."],
        [c("at git URL"), "A git repository. Its tags (" + c("v1.2.3") + " or " + c("1.2.3") + ") are its versions."],
        [c("at git URL branch NAME"), "The head of a branch."],
        [c("at git URL tag NAME") + ", " + c("rev COMMIT"), "One specific tag or commit."],
    ]))

    out.append('<h3 id="finding">How bring finds a file</h3>')
    out.append(table(["You write", "Quill loads"], [
        [c("bring util.text"), c("util/text.ql") + " under the package's " + c("source") + " folder (for a loose file, the entry file's folder)"],
        [c("bring shapes"), "the main module " + c("shapes.ql") + " of the package " + c("shapes") + ", if it is in " + c("needs")],
        [c("bring shapes.circle"), c("circle.ql") + " in the package " + c("shapes") + "'s source folder"],
        [c("bring std.math"), c("std/math.ql") + " from the Quill installation (no " + c("needs") + " line)"],
        [c("bring unsafe"), c("std/unsafe.ql") + ", and permission to use " + c("Mem") + " in this file"],
        [c("bring x as n"), "the same file, with its classes renamed " + c("n.Class")],
    ]))
    out.append("<ul><li>A module is loaded once, however many files bring it. Cycles are allowed.</li>"
               "<li>A package reaches only the packages in its own " + c("needs") + ".</li>"
               "<li>A name that is both a local module and a dependency is an error, not a guess.</li>"
               "<li>A local module or package called " + c("std") + " takes precedence over the bundled one.</li></ul>")

    out.append('<h3 id="dirs">Every file and folder the tools use</h3>')
    out.append(table(["Path", "Written by", "What it is"], [
        [c("quill.pkg"), "you, " + c("quill new") + ", " + c("quill add"), "The manifest."],
        [c("quill.lock"), c("quill install"), "Each dependency's exact version, source, commit and file hash. Commit it."],
        [c(".quill/deps/NAME-VERSION/"), c("quill install"), "Installed dependencies. Building refuses one whose files were edited."],
        [c("build/"), c("quill build"), "Executables. Set " + c("build_dir") + " in " + c(".qlrc") + " to move it."],
        [c("dist/"), c("quill web build"), "A built website."],
        [c("build/app/"), c("quill web app"), "A desktop app bundle."],
        [c(".qlrc"), "you, " + c("quill config --init"), "Settings for this folder and the ones below it."],
        [c("~/.qlrc"), "you, " + c("quill config --init global"), "Your settings everywhere else."],
        [c("~/.quill/git/"), c("quill install"), "Downloaded repositories, cached once per machine. " + c("QUILL_HOME") + " moves it."],
        [c("std/"), "the Quill installation", "The standard library (Part 3)."],
    ]))

    out.append('<h3 id="commands">Package commands</h3>')
    out.append(code('''
quill new NAME [--lib]     create a project (a library with --lib) in a new folder
quill init [--lib]         add a quill.pkg to the current folder
quill add NAME [CONSTRAINT] --git URL | --path DIR [--branch B | --tag T | --rev R]
quill drop NAME            remove a dependency
quill install [--locked] [--offline]
quill update [NAME ...]    move to newer versions
quill tree                 show what the project depends on
quill run | build | emit [FILE]    with no FILE, the project's start module
''', lang="sh"))
    out.append("<p>" + c("quill install") + " picks <strong>one</strong> version of each package that satisfies every "
               + c("needs") + " line in the whole tree, newest first, and says which constraints clashed when it cannot. "
               "Use " + c("quill install --locked") + " in CI, so the build fails instead of changing the lock. "
               "The details are in <a href=\"31-packages.html\">the packages lesson</a>.</p>")
    return "\n".join(out)


def builtins():
    out = ['<h3 id="builtins">Built in: no bring needed</h3>',
           "<p>These are part of every program.</p>"]
    out.append(table(["Function", "Result"], [
        [c("print(a, b, ...)"), "Prints the values separated by spaces, then a newline. Objects print through " + c("toString()") + "."],
        [c("str(x)"), "An " + c("int") + ", " + c("float") + ", " + c("bool") + " or object as text; " + c("null") + " gives " + c('"null"') + "."],
        [c("int(x)") + ", " + c("float(x)"), "Conversions: a " + c("float") + " is truncated, a " + c("bool") + " gives 0 or 1."],
        [c("len(x)"), "The bytes in a " + c("str") + ", or the elements of an " + c("Array") + " or any class with " + c("size()") + "."],
        [c("hash(x)"), "An integer hash: by contents for basic types and strings, by identity for objects."],
        [c("Console.readLine()"), "Reading input is in " + c("std.console") + ": " + c("bring std.console") + " first."],
        [c("range(n)") + ", " + c("range(a, b)"), "In a " + c("for") + " loop: 0 to n − 1, or a to b − 1."],
        [c("x.abs()") + ", " + c("a.min(b)") + ", " + c("a.max(b)"), "Methods on numbers, not functions: see the table below, or " + c("std.math") + "."],
        [c("heap_live()"), "How many heap objects are alive (for leak checks)."],
    ]))
    prelude = Q.Parser(Q.lex(Q.PRELUDE)).program()
    about = {"List": "a growable list: " + c("[1, 2, 3]") + ", " + c("new List[int]()"),
             "Map": "a hash map: " + c('{"a" -> 1}') + ", " + c("new Map[str, int]()") + ". Iteration order is unspecified.",
             "Set": "each value once: " + c("{1, 2, 3}") + ", " + c("new Set[str]()"),
             "Error": "the base class for exceptions, with a " + c("message: str") + " field",
             "Thread": "subclass it and override " + c("run") + "; " + c("start()") + " then " + c("join()"),
             "Mutex": c("lock()") + " and " + c("unlock()") + " around shared state"}
    rows = []
    for d in prelude:
        if d.name not in about:
            continue
        ms = [m.name for m in d.methods if m.access != "private" and m.name not in ("init", "deinit", "fromPanic")]
        rows.append([c(d.name + (f"[{', '.join(d.tparams)}]" if d.tparams else "")), about[d.name],
                     ", ".join(c(m) for m in ms)])
    rows.insert(0, [c("Array[T]"), "a fixed-size array: " + c("new Array[int](10)") + ", " + c("a.length"), "indexing only"])
    out.append(table(["Class", "What it is", "Methods"], rows))

    prim = read_module(os.path.join(QUILL, "std", "primitives.ql"))
    names = {"__Str": "str", "__Int": "int", "__Float": "float", "__Bool": "bool"}
    out.append("<p>Methods on the basic types never change the value; they return a new one. Write "
               + c('"hi".upper()') + " or " + c("(5).toHex()") + ".</p>")
    rows = []
    for cl in prim["classes"]:
        t = names.get(cl["name"])
        if not t:
            continue
        for m in cl["methods"]:
            params = m["params"][1:]
            ret = "" if m["ret"] in ("void", None) else m["ret"]
            if t == "str" and m["name"] == "join":
                s = "sep.join(items: List[str])"
            else:
                s = f"{t}.{m['name']}({', '.join(f'{n}: {ty}' for n, ty in params)})"
            rows.append([c(s), c(ret) if ret else "", linkify(m["doc"])])
    out.append(table(["Method", "Returns", "Does"], rows))
    return "\n".join(out)


def stdlib():
    mods = {m: read_module(os.path.join(QUILL, "std", m + ".ql")) for m in STD_ORDER}
    out = ['<h2 id="stdlib">Part 3: The standard library</h2>',
           "<p>The standard library is a set of modules written in Quill, in the " + c("std") + " folder of the "
           "installation. They work on every target, and need no " + c("needs") + " line: just " + c("bring")
           + " the module at the top of a file. Errors such as bad arguments or empty lists are thrown as "
           + c("Error") + ", so they can be caught. This reference is generated from the library's own source.</p>"]
    rows = []
    for group, names in STD_GROUPS:
        for m in names:
            mod = mods[m]
            first = " ".join(mod["paras"][0]) if mod["paras"] else ""
            first = re.split(r"(?<=[.:])\s", first, maxsplit=1)[0]
            rows.append([f'<a href="#std-{m}">{c(mod["bring"] or "bring std." + m)}</a>',
                         ", ".join(c(cl["name"]) for cl in mod["classes"]), linkify(first)])
    out.append(table(["Module", "Classes", "For"], rows))
    out.append(code('''
bring std.math
bring std.random
bring std.stats
bring std.text
bring std.encoding
bring std.hash

class Main:
    static def main():
        print("sqrt 2:", Math.sqrt(2.0), " gcd:", Math.gcd(12, 18))
        r = new Random(7)
        rolls: List[float] = []
        for i in range(10):
            rolls.add(float(r.between(1, 6)))
        print("mean roll:", Stats.mean(rolls), " median:", Stats.median(rolls))
        bytes = Text.bytes("Quill")
        print("hex:", Hex.encode(bytes), " base64:", Base64.encode(bytes))
        print("sha256:", Hash.sha256Hex("abc").substring(0, 16) + "...")
        try:
            Stats.mean([])
        catch Error as err:
            print("caught:", err.message)
''', run=True))
    out.append(builtins())

    for group, names in STD_GROUPS:
        out.append(f'<h3 id="{hyphen(group)}">{e(group)}</h3>')
        for m in names:
            mod = mods[m]
            out.append(f'<h4 id="std-{m}">{c(mod["bring"] or "bring std." + m)}</h4>')
            for para in mod["paras"]:
                text = " ".join(para)
                if re.match(r"^\s*\w[\w.]* = |^\s*(Console|Canvas|Html|Mem|Crypto)\.", para[0]) or "    " in para[0]:
                    continue
                out.append(f"<p>{linkify(text)}</p>")
            for cl in mod["classes"]:
                title = cl["name"] + (f"[{', '.join(cl['tparams'])}]" if cl["tparams"] else "")
                if cl["supers"]:
                    title += " < " + ", ".join(cl["supers"])
                out.append(f"<p><strong>{c('class ' + title)}</strong>" + (f": {linkify(cl['doc'])}" if cl["doc"] else "") + "</p>")
                rows = [[c(f"{cl['name'][0].lower() + cl['name'][1:]}.{n}"), c(t), "a field you can read"] for n, t in cl["fields"]]
                for meth in cl["methods"]:
                    call, ret = sig(cl["name"], meth)
                    rows.append([c(call), c(ret) if ret else "", linkify(meth["doc"])])
                out.append(table(["Call", "Returns", "Does"], rows))
            more = {"web": "web.md", "native": "native.md", "unsafe": "unsafe.md", "bare": "bare-metal.md",
                    "console": "console-art.md", "art": "console-art.md"}.get(m)
            if more:
                out.append(f'<p class="meta">More: <a href="https://github.com/aaryanbindage/Quill/blob/main/docs/{more}">docs/{more}</a></p>')
    out.append('<div class="callout"><p><strong>About the cryptography.</strong> ' + c("std.hash") + ", "
               + c("std.cipher") + " and " + c("std.crypto") + " are checked against the published test vectors and "
               "OpenSSL, but they have not been audited and are not hardened against side channels such as cache "
               "timing. They are fine for learning, tools and moderate-stakes data; for anything critical, use a "
               "vetted library. " + c("std.random") + " is not for security: use " + c("Crypto.randomBytes") + ".</p></div>")
    return "\n".join(out)


def page():
    n_methods = 0
    for m in STD_ORDER:
        n_methods += sum(len(cl["methods"]) for cl in read_module(os.path.join(QUILL, "std", m + ".ql"))["classes"])
    toc = [("#standards", "Part 1: The Quill standards"), ("#rules", "Rules the compiler enforces"), ("#naming", "Naming"),
           ("#layout", "Laying out a file"), ("#formatting", "Formatting"), ("#comments", "Comments and documentation"),
           ("#design", "Classes and visibility"), ("#protocols", "Methods the compiler looks for"), ("#errors", "Errors and exit codes"),
           ("#quality", "Testing and releasing"),
           ("#packages", "Part 2: Projects, packages and directories"), ("#layouts", "Standard layouts"),
           ("#manifest", "quill.pkg"), ("#finding", "How bring finds a file"), ("#dirs", "Every file and folder"),
           ("#commands", "Package commands"),
           ("#stdlib", "Part 3: The standard library"), ("#builtins", "Built in")] + \
          [(f"#{hyphen(g)}", g) for g, _ in STD_GROUPS]
    items, sub = [], False
    for href, label in toc:
        top = label.startswith("Part ")
        if top and sub:
            items.append("</ul></li>")
            sub = False
        if top:
            items.append(f'<li><a href="{href}">{e(label)}</a><ul>')
            sub = True
        else:
            items.append(f'<li><a href="{href}">{e(label)}</a></li>')
    items.append("</ul></li>")
    return f'''<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Quill docs: standards, packages and the standard library</title>
<link rel="icon" href="assets/icon.svg" type="image/svg+xml">
<link rel="stylesheet" href="assets/course.css">
</head>
<body data-slug="docs">
<!-- Generated by tools/build-docs.py from the Quill repository. Edit that script, not this file. -->
<main><article>
<h1>Quill docs</h1>
<p class="lede">The reference for writing Quill: the official standards for code, the layout of projects and packages, and every class and method in the standard library ({len(STD_ORDER)} modules, {n_methods} methods), generated from the library's own source.</p>

<section class="goals"><h2>On this page</h2><ul class="toc">
{"".join(items)}
</ul><p class="time">New to Quill? Start with <a href="index.html">the course</a>. Coming from another language? See <a href="from-js.html">From JavaScript</a>.</p></section>

{standards()}

{packages()}

{stdlib()}

</article></main>
<script src="assets/lessons.js"></script>
<script src="assets/course.js"></script>
</body>
</html>
'''


if __name__ == "__main__":
    out = os.path.join(ROOT, "docs.html")
    with open(out, "w", encoding="utf-8") as f:
        f.write(page())
    print(f"wrote {os.path.relpath(out)} from {QUILL}/std")
