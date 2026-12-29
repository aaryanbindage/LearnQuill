# LearnQuill

An interactive, browser-based course for the [Quill](https://github.com/aaryanbindage/Quill) programming language: **81 lessons and 6 projects**, from your first program to data structures, algorithms, software design, building your own language, web and desktop apps, performance, concurrency and a final capstone.

It also has guides for [JavaScript](from-js.html) and [React](from-react.html) developers, and [the Quill docs](docs.html): the official coding standards, the project and package layout, and a reference for the whole standard library.

Every example is a live editor. Press **Run** and the real Quill compiler turns your code into LLVM IR in your browser and runs it. No install needed.

## Run locally

It's a static site. Serve the folder with any web server:

```sh
python3 -m http.server 8000
# open http://localhost:8000
```

## Checking the lessons

`tools/check-lessons.js` runs every runnable example and compares its output with what the lesson expects. It needs a local Quill checkout (`~/quill`) and clang:

```sh
node tools/check-lessons.js *.html
```

## Updating from Quill

Two files are generated from a Quill checkout (default `~/quill`). Rebuild them when the compiler or its standard library changes:

```sh
python3 tools/bundle-compiler.py ~/quill   # assets/engine/compiler.json: the compiler the browser runs
python3 tools/build-docs.py ~/quill        # docs.html: the standard library reference comes from std/*.ql
```

## License

MIT
