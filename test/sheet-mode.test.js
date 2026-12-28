import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { installDom, memoryStore } from "./mini-dom.js";
import { createPanel } from "../src/ui.js";
import { mountSheetMode } from "../src/sheet-mode.js";
import { compileShape } from "../src/compile.js";

const noop = () => {};
const settle = () => new Promise((r) => setTimeout(r, 150));

describe("Cut and Fold's rows in the Files tab", () => {
  it("download their file, and save the project through the app", async () => {
    const doc = installDom({ store: memoryStore() });
    const panelEl = doc.getElementById("panel");
    const ui = createPanel(panelEl, { onPatch: noop, onNameChange: noop, onSave: noop });
    const last = compileShape({ base: "cube", circumdiameterMm: 140 });
    const downloads = [], saves = [];
    const mode = mountSheetMode({
      ui, viewer: { setAltModel: noop, highlightAlt: noop }, getLast: () => last, isDraftValid: () => true,
      download: (data, name, mime) => downloads.push([name, mime, data]),
      saveProject: (state, job, name) => saves.push([state, job, name]),
      printFiles: () => [], onProcessChange: noop, onJobChange: noop,
    });
    mode.setJob({ process: "cut", cut: { join: "fingers", sheetMm: 4 } });
    await settle();
    const rows = panelEl.querySelectorAll(".file-row");
    assert.deepEqual(rows.map((r) => r.querySelector(".file-name").textContent), ["_fit-strip.svg", ".svg", ".shapemaker.json", "_instructions.md"].map((end) => `cube_140mm_cut_fingers_4mm${end}`));
    for (const r of rows) r.querySelector("button").click();
    assert.deepEqual(downloads.map(([name, mime]) => [name.split("4mm")[1], mime]), [["_fit-strip.svg", "image/svg+xml"], [".svg", "image/svg+xml"], ["_instructions.md", "text/markdown"]]);
    assert.equal(saves.length, 1);
    assert.equal(saves[0][0].base, "cube");
    assert.deepEqual(saves[0][1], mode.savedJob(), "what's saved is the job in hand");
    assert.equal(saves[0][2], "cube_140mm_cut_fingers_4mm.shapemaker.json");
  });
});
