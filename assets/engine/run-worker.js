/* The run worker: executes one compiled program, then is thrown away (so Stop is just terminate()).
   in:  { ir, stdin }
   out: { out: Uint8Array, fd } ...   then { exit: code } | { trap: message } | { failed: message }   */
"use strict";
importScripts("qir.js");

const LIMIT = 2 << 20;          // stop after 2 MB of output: the page would choke on more
onmessage = e => {
  const { ir, stdin } = e.data;
  let sent = 0;
  try {
    const prog = QuillIR.load(ir, {
      stdin,
      write(bytes, fd) {
        sent += bytes.length;
        postMessage({ out: bytes, fd: fd || 1 }, [bytes.buffer]);
        if (sent > LIMIT) throw new QuillIR.QuillTrap("the program printed more than 2 MB, so it was stopped");
      },
    });
    postMessage({ exit: prog.run() });
  } catch (err) {
    if (err instanceof QuillIR.QuillTrap) postMessage({ trap: err.message });
    else postMessage({ failed: String(err && err.message || err) });
  }
};
