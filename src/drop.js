/**
 * Dropping a project file anywhere on the page. A cover goes over the page
 * while a file is dragged across it, so leaving the cover means leaving the
 * page. An open dialog lies above the cover and takes the events instead;
 * leaving the page from there goes to no other element.
 */

const isProject = (file) => /\.shapemaker\.json$/i.test(file.name);
const isJson = (file) => /\.json$/i.test(file.name) || file.type === "application/json";

/** Files from outside, not text or a link dragged within the page. */
const carriesFiles = (e) => [...(e.dataTransfer?.types ?? [])].includes("Files");

/**
 * @param {EventTarget} target  the window
 * @param {{ hidden: boolean }} cover
 * @param {{ canOpen: () => boolean, onFile: (file: File) => void, onOther: () => void }} on
 *   onOther: files were dropped, none of them JSON
 */
export function acceptDrops(target, cover, { canOpen, onFile, onOther }) {
  const over = (e) => {
    if (!carriesFiles(e)) return;
    // Always taken, or the browser leaves the app to show the file.
    e.preventDefault();
    const open = canOpen();
    e.dataTransfer.dropEffect = open ? "copy" : "none";
    cover.hidden = !open;
  };
  target.addEventListener("dragenter", over);
  target.addEventListener("dragover", over);
  target.addEventListener("dragleave", (e) => {
    if (e.target === cover || !e.relatedTarget) cover.hidden = true;
  });
  target.addEventListener("drop", (e) => {
    if (!carriesFiles(e)) return;
    e.preventDefault();
    cover.hidden = true;
    if (!canOpen()) return;
    // Other JSON may come along, such as a build's manifest.
    const files = [...e.dataTransfer.files], file = files.find(isProject) ?? files.find(isJson);
    if (file) onFile(file);
    else onOther();
  });
}
