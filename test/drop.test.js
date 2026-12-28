import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { acceptDrops } from "../src/drop.js";

const json = { name: "lamp.shapemaker.json", type: "" };
const stl = { name: "lamp.stl", type: "model/stl" };

function page({ open = true } = {}) {
  const target = new EventTarget(), cover = { hidden: true }, opened = [];
  let other = 0;
  const now = { open };
  acceptDrops(target, cover, { canOpen: () => now.open, onFile: (f) => opened.push(f.name), onOther: () => other++ });
  const send = (type, { files = [], types = ["Files"], at = target, to = null } = {}) => {
    const e = new Event(type, { cancelable: true });
    e.dataTransfer = { types, files, dropEffect: "" };
    Object.defineProperty(e, "target", { value: at });
    e.relatedTarget = to;
    target.dispatchEvent(e);
    return e;
  };
  return { cover, opened, now, send, others: () => other };
}

describe("dropping a file on the page", () => {
  it("covers the page while a file is over it, and opens the one dropped", () => {
    const p = page();
    assert.equal(p.send("dragenter").defaultPrevented, true);
    assert.equal(p.cover.hidden, false);
    const over = p.send("dragover");
    assert.equal(over.defaultPrevented, true);
    assert.equal(over.dataTransfer.dropEffect, "copy");
    assert.equal(p.send("drop", { files: [json] }).defaultPrevented, true);
    assert.equal(p.cover.hidden, true);
    assert.deepEqual(p.opened, [json.name]);
  });

  it("uncovers only when the file leaves the page, not an element under it", () => {
    const p = page();
    p.send("dragenter");
    p.send("dragleave", { at: {}, to: p.cover });
    assert.equal(p.cover.hidden, false);
    p.send("dragleave", { at: p.cover, to: {} });
    assert.equal(p.cover.hidden, true);
    p.send("dragover");
    p.send("dragleave", { at: { tagName: "DIALOG" } });
    assert.equal(p.cover.hidden, true, "from a dialog over the cover");
  });

  it("finds the project among other files, and says so when there is none", () => {
    const p = page();
    p.send("drop", { files: [stl, json] });
    assert.deepEqual(p.opened, [json.name]);
    const e = p.send("drop", { files: [stl] });
    assert.equal(e.defaultPrevented, true, "or the browser leaves the app");
    assert.equal(p.others(), 1);
    p.send("drop", { files: [{ name: "export", type: "application/json" }] });
    assert.deepEqual(p.opened, [json.name, "export"]);
  });

  it("takes the project over other JSON, such as a build's manifest", () => {
    const p = page();
    p.send("drop", { files: [{ name: "manifest.json", type: "application/json" }, json] });
    assert.deepEqual(p.opened, [json.name]);
  });

  it("leaves text and links dragged within the page alone", () => {
    const p = page();
    for (const type of ["dragenter", "dragover", "drop"]) assert.equal(p.send(type, { types: ["text/plain"] }).defaultPrevented, false, type);
    assert.equal(p.cover.hidden, true);
  });

  it("opens nothing while the app can't, and still keeps the page", () => {
    const p = page({ open: false });
    const over = p.send("dragover");
    assert.equal(over.defaultPrevented, true);
    assert.equal(over.dataTransfer.dropEffect, "none");
    assert.equal(p.cover.hidden, true);
    assert.equal(p.send("drop", { files: [json] }).defaultPrevented, true);
    assert.deepEqual(p.opened, []);
    assert.equal(p.others(), 0);
  });
});
