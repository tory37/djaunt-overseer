"use strict";

window.addEventListener("message", event => {
  const port = event.ports[0];
  const options = JSON.parse(event.data);

  // xterm 6 generates style sheets for the viewport, theme and character grid.
  const createElement = document.createElement.bind(document);
  document.createElement = (tag, init) => {
    const element = createElement(tag, init);
    if (tag === "style") element.nonce = options.styleNonce;
    return element;
  };

  const terminal = new Terminal({
    allowProposedApi: true,
    fontFamily: "monospace",
    fontSize: options.fontSize,
    lineHeight: 1.25,
    theme: options.theme,
    screenReaderMode: options.screenReader,
    scrollback: 5000,
    logLevel: "off",
    linkHandler: { activate() {} }
  });
  const fit = new FitAddon.FitAddon();
  terminal.loadAddon(fit);
  terminal.loadAddon(new Unicode11Addon.Unicode11Addon());
  terminal.unicode.activeVersion = "11";
  const container = document.getElementById("terminal");
  terminal.open(container);
  terminal.textarea.setAttribute("aria-label", "Terminal input");
  terminal.textarea.setAttribute("autocapitalize", "off");
  container.addEventListener("click", () => terminal.focus());

  // The PC already handles xterm's automatic replies. Only forward user input.
  let userInput = false;
  terminal._core.coreService.onUserInput(() => { userInput = true; });
  terminal.onData(input => {
    if (userInput) port.postMessage(JSON.stringify({ input }));
    userInput = false;
  });

  // Frames stop when the web engine stalls, so the app learns that the first screen was really drawn.
  const tellDrawn = () => requestAnimationFrame(() => requestAnimationFrame(() => port.postMessage(JSON.stringify({ drawn: true }))));
  let hasOutput = false;
  port.onmessage = message => {
    terminal.write(message.data, hasOutput ? undefined : tellDrawn);
    hasOutput = true;
  };
  new ResizeObserver(() => {
    if (!container.clientWidth || !container.clientHeight) return;
    fit.fit();
    port.postMessage(JSON.stringify({ cols: terminal.cols, rows: terminal.rows }));
  }).observe(container);
}, { once: true });
