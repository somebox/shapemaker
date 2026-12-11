/**
 * Three.js viewer: mm grid plate, orbit camera (model stays fixed),
 * face pick via faceId → skeleton face, orientation matrix at draw time,
 * edge hover/select via invisible LineSegments over skeleton edges.
 */

import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";

/**
 * @param {HTMLElement} container
 * @param {{
 *   onFacePick?: (faceIndex: number) => void,
 *   onEdgeHover?: (info: { edgeIndex: number, lengthMm: number }|null) => void,
 *   onEdgeSelect?: (info: { edgeIndex: number, lengthMm: number }|null) => void,
 *   onSplitToggle?: (on: boolean) => void,
 *   onSplitReorient?: () => void,
 *   onSplitPlane?: (index: number) => void,
 * }} [opts]
 */
export function createViewer(container, opts = {}) {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x121214);

  const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 2000);
  camera.position.set(120, 90, 140);
  camera.up.set(0, 0, 1); // Z-up — print plate is XY, Z is height

  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  container.appendChild(renderer.domElement);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(0, 0, 40);
  controls.enableDamping = true;
  controls.update();

  // Lights
  scene.add(new THREE.AmbientLight(0xffffff, 0.55));
  const key = new THREE.DirectionalLight(0xffffff, 0.85);
  key.position.set(80, 60, 120);
  scene.add(key);
  const fill = new THREE.DirectionalLight(0xaaccff, 0.35);
  fill.position.set(-60, -40, 80);
  scene.add(fill);

  // Build plate: 10 mm squares, bolder every 50 mm, with mm labels
  scene.add(makePlateGrid(200));

  const modelGroup = new THREE.Group();
  scene.add(modelGroup);

  // Section plane — opt-in preview clip. Off until the user engages it.
  const sectionPlane = new THREE.Plane(new THREE.Vector3(0, 0, -1), 1e6);
  renderer.localClippingEnabled = false;
  let sectionEngaged = false;
  let sectionZ = 1e6;
  /** @type {'solid'|'hollow'} */
  let meshDepth = "hollow";
  /** @type {THREE.Mesh | null} */
  let sectionFill = null;

  // Viewport tools: section plane + print-risk (not in the side panel).
  const sectionHud = document.createElement("div");
  sectionHud.className = "section-hud";
  sectionHud.innerHTML = `
    <label class="section-hud-toggle">
      <input type="checkbox" data-section-on />
      <span>Section</span>
    </label>
    <input type="range" data-section-z min="0" max="100" step="0.5" value="100" disabled aria-label="Section plane height" />
    <label class="section-hud-toggle" data-risk-toggle>
      <input type="checkbox" data-print-risk />
      <span>Print risk</span>
    </label>
    <label class="section-hud-toggle" title="Split for printing — preview two halves, export two STLs">
      <input type="checkbox" data-split-on />
      <span>Split</span>
      <span class="split-score" data-split-score hidden></span>
      <span class="split-note" data-split-note hidden></span>
    </label>
    <button type="button" class="split-reorient" data-split-reorient hidden
      title="Next print-friendlier orientation (session only)">&#x27F3;</button>
    <input type="range" class="split-plane" data-split-plane hidden
      min="0" max="0" step="1" value="0"
      title="Cut height — valid gaps only; seam / shape, not print quality"
      aria-label="Split cut height" />
  `;
  container.appendChild(sectionHud);
  const sectionOnEl = sectionHud.querySelector("[data-section-on]");
  const sectionZEl = sectionHud.querySelector("[data-section-z]");
  const printRiskEl = sectionHud.querySelector("[data-print-risk]");
  const riskToggle = sectionHud.querySelector("[data-risk-toggle]");
  const splitOnEl = sectionHud.querySelector("[data-split-on]");
  const splitNoteEl = sectionHud.querySelector("[data-split-note]");
  const splitScoreEl = sectionHud.querySelector("[data-split-score]");
  const splitReorientEl = sectionHud.querySelector("[data-split-reorient]");
  const splitPlaneEl = sectionHud.querySelector("[data-split-plane]");

  // In-view dimension callout (HTML overlay in container).
  const dimCallout = document.createElement("div");
  dimCallout.className = "dim-callout";
  dimCallout.hidden = true;
  container.appendChild(dimCallout);

  let meshObj = null;
  let focusMesh = null;
  let edgePick = null;
  let edgeHighlight = null;
  let riskGroup = null;
  let lastRisk = null;
  let printOverlayOn = false;
  let faceIdAttr = null;
  let edgeLengths = null;
  /** The edge each pick segment is part of (`edgeSegments`), and each edge's first segment. */
  let edgeOfSegment = null;
  let edgeFirstSegment = null;
  let selectedEdge = null;
  let hoverEdge = null;
  let hasFramed = false;
  let lastHeightMm = 100;
  let lastExtents = null;
  let splitGroup = null;
  let splitActive = false;
  let altObj = null;
  const raycaster = new THREE.Raycaster();
  raycaster.params.Line.threshold = 1.8;
  const pointer = new THREE.Vector2();

  /**
   * Replace geometry and placement.
   * @param {object} mesh
   * @param {object} orientation
   * @param {{ frame?: boolean, skeleton?: { positions: Float64Array, edges: number[][] }, edgePaths?: EdgePaths, depth?: string, heightMm?: number }} [opts]
   *   `edgePaths`: where the skeleton's edges run on the print, where that
   *   is not the skeleton (a print on a form). Edges are picked and lit
   *   there; their lengths stay the shape's.
   */
  /** Dispose every geometry/material at or below `obj` (Groups included). */
  function disposeObject3D(obj) {
    obj.traverse((c) => {
      c.geometry?.dispose?.();
      if (c.material) {
        if (Array.isArray(c.material)) c.material.forEach((m) => m.dispose());
        else c.material.dispose();
      }
    });
  }

  /** Triangle-soup positions for mesh triangles whose faceId is in `ids`. */
  function trianglesForFaceIds(ids) {
    if (!meshObj || !faceIdAttr) return [];
    const pos = meshObj.geometry.getAttribute("position");
    const idx = meshObj.geometry.getIndex();
    const verts = [];
    const set = new Set(ids);
    for (let t = 0; t < faceIdAttr.length; t++) {
      if (!set.has(faceIdAttr[t])) continue;
      for (let k = 0; k < 3; k++) {
        const vi = idx.getX(t * 3 + k);
        verts.push(pos.getX(vi), pos.getY(vi), pos.getZ(vi));
      }
    }
    return verts;
  }

  function setMesh(mesh, orientation, { frame = false, skeleton = null, edgePaths = null, depth = "hollow", heightMm = null } = {}) {
    // Defensive: drop any live split preview when the underlying mesh
    // changes, and tell the session adapter so its lock state follows —
    // regenerate() normally disables split first, but this must hold even
    // if a future path calls setMesh directly.
    if (splitActive) {
      setSplitPreview(null);
      opts.onSplitToggle?.(false);
    }
    while (modelGroup.children.length) {
      const c = modelGroup.children[0];
      modelGroup.remove(c);
      disposeObject3D(c);
    }
    meshObj = null;
    altObj = null;
    focusMesh = null;
    edgePick = null;
    edgeHighlight = null;
    riskGroup = null;
    faceIdAttr = mesh.faceId;
    meshDepth = depth === "solid" ? "solid" : "hollow";
    if (heightMm != null && Number.isFinite(heightMm) && heightMm > 0) {
      syncSectionHudMax(heightMm);
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(mesh.positions, 3));
    geo.setIndex(new THREE.BufferAttribute(mesh.indices, 1));

    // Flat shading so the preview shows the same facets the STL exports.
    // DoubleSide so section cuts stay lit on both walls; a fill cap (below)
    // keeps solids from reading as an empty shell when clipped.
    const mat = new THREE.MeshStandardMaterial({
      color: 0xc4a882,
      metalness: 0.05,
      roughness: 0.55,
      side: THREE.DoubleSide,
      flatShading: true,
      clippingPlanes: sectionEngaged ? [sectionPlane] : [],
      clipShadows: true,
      // Set back a hair so lines drawn on the surface (an edge traced along
      // a curved form, a flat-edge mark) are not cut into dashes by it.
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    });
    meshObj = new THREE.Mesh(geo, mat);
    modelGroup.add(meshObj);

    // Selection persists by index, which only means anything while the edge
    // list keeps its shape — a different count (base/density/subdiv change)
    // would silently re-target an unrelated edge.
    const edgeShapeKept = skeleton?.edges?.length === edgeLengths?.length;

    if (skeleton?.edges?.length) {
      edgeLengths = new Float64Array(skeleton.edges.length);
      const pos = skeleton.positions;
      for (let e = 0; e < skeleton.edges.length; e++) {
        const [i, j] = skeleton.edges[e];
        edgeLengths[e] = Math.hypot(pos[j * 3] - pos[i * 3], pos[j * 3 + 1] - pos[i * 3 + 1], pos[j * 3 + 2] - pos[i * 3 + 2]);
      }
      const drawn = edgeSegments({ ...skeleton, edgePaths }, skeleton.edges.map((_, e) => e));
      edgeOfSegment = drawn.edgeOf;
      edgeFirstSegment = new Int32Array(skeleton.edges.length + 1).fill(drawn.edgeOf.length);
      for (let k = drawn.edgeOf.length - 1; k >= 0; k--) edgeFirstSegment[drawn.edgeOf[k]] = k;
      const eg = new THREE.BufferGeometry();
      eg.setAttribute("position", new THREE.Float32BufferAttribute(drawn.pts, 3));
      edgePick = new THREE.LineSegments(
        eg,
        new THREE.LineBasicMaterial({
          transparent: true,
          opacity: 0,
          depthWrite: false,
        }),
      );
      // Keep pickable; invisible
      edgePick.visible = true;
      modelGroup.add(edgePick);
    } else {
      edgeLengths = null;
    }

    // Re-apply selection highlight after rebuild. Re-emit the selection so
    // the pinned length readout tracks the new geometry (a size drag scales
    // every edge; a base change may drop the index entirely).
    if (selectedEdge != null && edgeShapeKept && edgeLengths) {
      showEdgeHighlight(selectedEdge, 0xc4a882);
      opts.onEdgeSelect?.({
        edgeIndex: selectedEdge,
        lengthMm: edgeLengths[selectedEdge],
      });
    } else if (selectedEdge != null) {
      selectedEdge = null;
      opts.onEdgeSelect?.(null);
    }

    // Apply orientation matrix to the group (not the buffers)
    const M = orientation.matrix;
    const mat4 = new THREE.Matrix4().fromArray(M);
    modelGroup.matrixAutoUpdate = false;
    modelGroup.matrix.copy(mat4);
    modelGroup.updateMatrixWorld(true);

    if (frame || !hasFramed) {
      frameObject();
      hasFramed = true;
    }
    // Mesh rebuild disposed the risk group; redraw if overlay is on.
    redrawPrintRisk();
    updateSectionFill();
  }

  function showEdgeHighlight(edgeIndex, color) {
    if (edgeHighlight) {
      modelGroup.remove(edgeHighlight);
      edgeHighlight.geometry.dispose();
      edgeHighlight.material.dispose();
      edgeHighlight = null;
    }
    if (!edgePick || edgeIndex == null) return;
    const src = edgePick.geometry.getAttribute("position");
    const pts = [];
    for (let k = edgeFirstSegment[edgeIndex]; k < edgeOfSegment.length && edgeOfSegment[k] === edgeIndex; k++) {
      for (const a of [2 * k, 2 * k + 1]) pts.push(src.getX(a), src.getY(a), src.getZ(a));
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
    edgeHighlight = new THREE.LineSegments(
      g,
      new THREE.LineBasicMaterial({ color, linewidth: 2 }),
    );
    modelGroup.add(edgeHighlight);
  }

  /** Point the camera at the model from a ¾ view. */
  function frameObject() {
    if (!meshObj) return;
    const box = new THREE.Box3().setFromObject(modelGroup);
    const center = box.getCenter(new THREE.Vector3());
    // Frame by the bounding sphere, not the box max-dimension: a cube's box
    // edge is 58% of its corner diagonal, so box framing zoomed cubes (and
    // tetrahedra) in far past round solids of the same circumdiameter.
    meshObj.geometry.computeBoundingSphere();
    const radius = meshObj.geometry.boundingSphere?.radius || 50;
    const dist = radius * 3.6;
    controls.target.copy(center);
    camera.position.set(center.x + dist * 0.7, center.y - dist * 0.8, center.z + dist * 0.55);
    controls.update();
  }

  /**
   * Draw approximate print-risk overlays (flat edges + overhang faces).
   * @param {{
   *   skeleton: { positions: Float64Array, edges: number[][] },
   *   flatEdgeIndices?: number[],
   *   flatPaths?: EdgePaths | null,
   *   overhangFaceIndices?: number[],
   * } | null} risk  `flatPaths`: on a form, the flat runs of the edges
   *   (drawn in place of whole `flatEdgeIndices` edges)
   */
  function setPrintRisk(risk) {
    lastRisk = risk;
    redrawPrintRisk();
  }

  function setPrintOverlay(on) {
    printOverlayOn = !!on;
    if (printRiskEl) printRiskEl.checked = printOverlayOn;
    if (riskToggle) riskToggle.dataset.on = printOverlayOn ? "1" : "0";
    redrawPrintRisk();
  }

  printRiskEl?.addEventListener("change", () => {
    setPrintOverlay(printRiskEl.checked);
  });

  function redrawPrintRisk() {
    if (riskGroup) {
      modelGroup.remove(riskGroup);
      disposeObject3D(riskGroup);
      riskGroup = null;
    }
    const risk = printOverlayOn ? lastRisk : null;
    if (!risk || !meshObj) return;
    const group = new THREE.Group();
    const { skeleton, flatEdgeIndices = [], flatPaths = null, overhangFaceIndices = [] } = risk;

    if (flatEdgeIndices.length && skeleton?.edges && skeleton?.positions) {
      const pts = flatPaths ? pathSegments(flatPaths) : edgeSegments(skeleton, flatEdgeIndices).pts;
      if (pts.length) {
        const g = new THREE.BufferGeometry();
        g.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
        group.add(
          new THREE.LineSegments(
            g,
            new THREE.LineBasicMaterial({
              // Hot amber — flat bridges need to pop against the model.
              color: 0xffb020,
              linewidth: 2,
              clippingPlanes: sectionEngaged ? [sectionPlane] : [],
            }),
          ),
        );
      }
    }

    if (overhangFaceIndices.length) {
      const verts = trianglesForFaceIds(overhangFaceIndices);
      if (verts.length) {
        const g = new THREE.BufferGeometry();
        g.setAttribute("position", new THREE.Float32BufferAttribute(verts, 3));
        group.add(
          new THREE.Mesh(
            g,
            new THREE.MeshBasicMaterial({
              // Hot coral/red — overhang faces more obvious than the soft wash.
              color: 0xff4a3a,
              transparent: true,
              opacity: 0.55,
              side: THREE.DoubleSide,
              depthTest: true,
              polygonOffset: true,
              polygonOffsetFactor: -2,
              polygonOffsetUnits: -2,
              clippingPlanes: sectionEngaged ? [sectionPlane] : [],
            }),
          ),
        );
      }
    }

    if (!group.children.length) return;
    riskGroup = group;
    modelGroup.add(riskGroup);
  }

  /**
   * Preview-only section plane. Pass null/undefined or engage=false to disable.
   * @param {number | null | undefined} zMm
   * @param {{ engage?: boolean }} [opts]
   */
  function setSectionPlane(zMm, { engage } = {}) {
    if (engage === false || zMm == null || !Number.isFinite(zMm)) {
      sectionEngaged = false;
      sectionZ = 1e6;
      sectionPlane.constant = 1e6;
      renderer.localClippingEnabled = false;
      applyClippingToMaterials();
      updateSectionFill();
      syncSectionHudUi();
      return;
    }
    sectionEngaged = true;
    sectionZ = zMm;
    sectionPlane.constant = zMm;
    renderer.localClippingEnabled = true;
    applyClippingToMaterials();
    updateSectionFill();
    syncSectionHudUi();
  }

  function applyClippingToMaterials() {
    const planes = sectionEngaged ? [sectionPlane] : [];
    modelGroup.traverse((c) => {
      if (c.material && "clippingPlanes" in c.material) {
        c.material.clippingPlanes = planes;
        c.material.needsUpdate = true;
      }
    });
  }

  /**
   * Opaque horizontal fill at the clip height so a solid cut reads as a
   * cross-section rather than an empty shell. Hidden when section is off.
   */
  function updateSectionFill() {
    if (sectionFill) {
      scene.remove(sectionFill);
      sectionFill.geometry.dispose();
      sectionFill.material.dispose();
      sectionFill = null;
    }
    if (!sectionEngaged || !meshObj) return;
    const box = new THREE.Box3().setFromObject(modelGroup);
    if (box.isEmpty()) return;
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    // Slightly oversized so the rim doesn't show a gap.
    const geo = new THREE.PlaneGeometry(
      Math.max(size.x, 1) * 1.02,
      Math.max(size.y, 1) * 1.02,
    );
    const mat = new THREE.MeshBasicMaterial({
      color: meshDepth === "solid" ? 0x5a5044 : 0x3a3a42,
      transparent: true,
      opacity: 0.35,
      side: THREE.DoubleSide,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    });
    sectionFill = new THREE.Mesh(geo, mat);
    // PlaneGeometry lies in XY — correct for a Z = const bed-plane cap.
    sectionFill.position.set(center.x, center.y, sectionZ);
    sectionFill.renderOrder = 2;
    scene.add(sectionFill);
  }

  function syncSectionHudMax(heightMm) {
    lastHeightMm = Math.max(1, heightMm);
    const max = Math.round(lastHeightMm * 10) / 10;
    sectionZEl.max = String(max);
    if (!sectionEngaged) {
      sectionZEl.value = String(max);
    } else if (Number(sectionZEl.value) > max) {
      sectionZEl.value = String(max);
      sectionZ = max;
      sectionPlane.constant = max;
      updateSectionFill();
    }
  }

  function syncSectionHudUi() {
    sectionOnEl.checked = sectionEngaged;
    sectionZEl.disabled = !sectionEngaged;
    sectionHud.dataset.on = sectionEngaged ? "1" : "0";
  }

  sectionOnEl.addEventListener("change", () => {
    if (sectionOnEl.checked) {
      const z = Number(sectionZEl.value);
      setSectionPlane(Number.isFinite(z) ? z : lastHeightMm, { engage: true });
    } else {
      setSectionPlane(null, { engage: false });
    }
  });
  sectionZEl.addEventListener("input", () => {
    if (!sectionEngaged) return;
    setSectionPlane(Number(sectionZEl.value), { engage: true });
  });
  syncSectionHudUi();

  /**
   * Show/hide split preview. Halves are already in placed coordinates;
   * B rests on the plate, A lifts by gapMm. Pass null to clear.
   * @param {{ a: object, b: object, planeZ: number, gapMm: number,
   *            overhang?: { a: { support: number }, b: { support: number } },
   *            planes?: object[], planeIndex?: number } | null} payload
   */
  function setSplitPreview(payload) {
    setSplitNote(null);
    if (splitGroup) {
      scene.remove(splitGroup);
      disposeObject3D(splitGroup);
      splitGroup = null;
    }
    if (!payload) {
      splitActive = false;
      splitOnEl.checked = false;
      splitReorientEl.hidden = true;
      if (splitScoreEl) splitScoreEl.hidden = true;
      if (splitPlaneEl) splitPlaneEl.hidden = true;
      modelGroup.visible = true;
      sectionOnEl.disabled = false;
      riskToggle.style.pointerEvents = "";
      riskToggle.style.opacity = "";
      if (lastExtents) setDimensionCallout(lastExtents, true);
      return;
    }
    splitActive = true;
    splitOnEl.checked = true;
    splitReorientEl.hidden = false;
    // Force-off Section — its scene-level fill would linger.
    setSectionPlane(null, { engage: false });
    sectionOnEl.disabled = true;
    riskToggle.style.pointerEvents = "none";
    riskToggle.style.opacity = "0.4";
    dimCallout.hidden = true;
    modelGroup.visible = false;

    const { a, b, planeZ, gapMm, overhang, planes, planeIndex } = payload;
    if (splitScoreEl) {
      if (overhang) {
        splitScoreEl.hidden = false;
        splitScoreEl.textContent =
          `A ${fmtSupport(overhang.a.support)} · B ${fmtSupport(overhang.b.support)}`;
        splitScoreEl.title =
          "Projected overhang (mm²) with the cut on the bed — relative, not a slicer estimate";
      } else {
        splitScoreEl.hidden = true;
      }
    }
    if (splitPlaneEl) {
      if (planes?.length > 1) {
        splitPlaneEl.hidden = false;
        splitPlaneEl.max = String(planes.length - 1);
        splitPlaneEl.value = String(planeIndex ?? 0);
      } else {
        splitPlaneEl.hidden = true;
      }
    }
    splitGroup = new THREE.Group();
    const mkHalf = (mesh, zOff) => {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.BufferAttribute(mesh.positions, 3));
      geo.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
      const mat = new THREE.MeshStandardMaterial({
        color: 0xc4a882,
        metalness: 0.05,
        roughness: 0.55,
        side: THREE.DoubleSide,
        flatShading: true,
      });
      const m = new THREE.Mesh(geo, mat);
      m.position.z = zOff;
      return m;
    };
    splitGroup.add(mkHalf(b, 0));
    splitGroup.add(mkHalf(a, gapMm));

    // Translucent cut-plane indicator between the halves.
    const box = new THREE.Box3();
    const pa = a.positions;
    for (let i = 0; i < pa.length; i += 3) {
      box.expandByPoint(new THREE.Vector3(pa[i], pa[i + 1], planeZ));
    }
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const planeGeo = new THREE.PlaneGeometry(
      Math.max(size.x, 1) * 1.05,
      Math.max(size.y, 1) * 1.05,
    );
    const planeMat = new THREE.MeshBasicMaterial({
      color: 0x6a9cff,
      transparent: true,
      opacity: 0.22,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const planeMesh = new THREE.Mesh(planeGeo, planeMat);
    // The gap opens above B (A lifts by gapMm), so the visual cut plane
    // sits at the cut height plus half the gap — between the halves.
    planeMesh.position.set(center.x, center.y, planeZ + gapMm * 0.5);
    splitGroup.add(planeMesh);
    scene.add(splitGroup);
  }

  /** Transient HUD message beside the Split toggle (null clears). */
  function setSplitNote(text) {
    if (!splitNoteEl) return;
    splitNoteEl.textContent = text || "";
    splitNoteEl.hidden = !text;
  }

  function setSplitEnabled(on) {
    splitOnEl.disabled = !on;
    splitOnEl.title = on
      ? "Split for printing — preview two halves, export two STLs"
      : "Fix errors to split";
  }

  splitOnEl.addEventListener("change", () => {
    opts.onSplitToggle?.(splitOnEl.checked);
  });
  splitReorientEl.addEventListener("click", () => {
    opts.onSplitReorient?.();
  });
  splitPlaneEl.addEventListener("change", () => {
    opts.onSplitPlane?.(Number(splitPlaneEl.value));
  });

  /**
   * Show/hide an in-view dimension callout near the model.
   * @param {{ width: number, depth: number, height: number } | null} extentsMm
   * @param {boolean} [visible]
   */
  function setDimensionCallout(extentsMm, visible = true) {
    lastExtents = extentsMm;
    if (extentsMm?.height != null) syncSectionHudMax(extentsMm.height);
    if (!visible || !extentsMm) {
      dimCallout.hidden = true;
      return;
    }
    const { width, depth, height } = extentsMm;
    dimCallout.textContent = `${fmtMm(width)} × ${fmtMm(depth)} × ${fmtMm(height)} mm`;
    dimCallout.hidden = false;
  }

  function fmtMm(n) {
    return Number.isFinite(n)
      ? (Math.round(n * 10) / 10).toFixed(1).replace(/\.0$/, "")
      : "—";
  }

  function fmtSupport(n) {
    if (!Number.isFinite(n)) return "—";
    if (n >= 1000) return `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k`;
    return String(Math.round(n));
  }

  function setFocusFaces(ids) {
    if (focusMesh) {
      modelGroup.remove(focusMesh);
      focusMesh.geometry.dispose();
      focusMesh.material.dispose();
      focusMesh = null;
    }
    if (!meshObj || !ids?.length || !faceIdAttr) return;

    const verts = trianglesForFaceIds(ids);
    if (!verts.length) return;
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(verts, 3));
    focusMesh = new THREE.Mesh(
      g,
      new THREE.MeshBasicMaterial({
        color: 0xffcc44,
        transparent: true,
        opacity: 0.55,
        side: THREE.DoubleSide,
        depthTest: true,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      }),
    );
    modelGroup.add(focusMesh);
    const mine = focusMesh;
    if (focusTimer) clearTimeout(focusTimer);
    focusTimer = setTimeout(() => {
      if (focusMesh !== mine) return;
      modelGroup.remove(mine);
      mine.geometry.dispose();
      mine.material.dispose();
      focusMesh = null;
    }, 400);
  }
  let focusTimer = null;

  function updateEdgeThreshold() {
    // ~6 px in screen space → world units at the orbit target distance.
    const dist = camera.position.distanceTo(controls.target);
    const fov = (camera.fov * Math.PI) / 180;
    const height = Math.max(renderer.domElement.clientHeight, 1);
    const worldPerPixel = (2 * dist * Math.tan(fov / 2)) / height;
    raycaster.params.Line.threshold = Math.min(
      Math.max(worldPerPixel * 6, 0.2),
      dist * 0.05,
    );
  }

  /**
   * Raycast edges and surface together. The edge-line raycast is infinite —
   * a ray through an opening passes within threshold of interior edge lines
   * on the far side — so an edge only counts when its hit is not buried
   * behind the surface the ray strikes first.
   * @returns {{ edge: {edgeIndex:number, lengthMm:number}|null, faceId: number|null }}
   */
  function pickAt(ev) {
    const rect = renderer.domElement.getBoundingClientRect();
    pointer.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
    pointer.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
    updateEdgeThreshold();
    raycaster.setFromCamera(pointer, camera);
    const faceHit = meshObj ? raycaster.intersectObject(meshObj, false)[0] : null;
    let edge = null;
    if (edgePick && edgeLengths) {
      const hit = raycaster.intersectObject(edgePick, false)[0];
      const seg = hit?.index;
      if (seg != null) {
        const edgeIndex = edgeOfSegment[Math.floor(seg / 2)] ?? -1;
        const occluded =
          faceHit &&
          hit.distance > faceHit.distance + raycaster.params.Line.threshold * 2;
        if (edgeIndex >= 0 && edgeIndex < edgeLengths.length && !occluded) {
          edge = { edgeIndex, lengthMm: edgeLengths[edgeIndex] };
        }
      }
    }
    // With parts on show, a click finds the part it lands on: through an
    // opening that is the panel behind, not the shape's filled face.
    if (altObj) {
      const altHit = raycaster.intersectObject(altObj, true).find((h) => h.object.isMesh);
      return { edge, faceId: altHit?.object.userData.faceId ?? null };
    }
    const tri = faceHit?.faceIndex;
    const faceId = tri != null && faceIdAttr ? faceIdAttr[tri] : null;
    return { edge, faceId };
  }

  function onPointerMove(ev) {
    if (splitActive) return;
    const info = pickAt(ev).edge;
    const next = info?.edgeIndex ?? null;
    if (next === hoverEdge) return;
    hoverEdge = next;
    if (selectedEdge == null) {
      showEdgeHighlight(next, 0xd8c9ae);
    }
    opts.onEdgeHover?.(info);
  }

  function onClickPick(ev) {
    if (splitActive) return;
    // Prefer edge when close; otherwise face
    const { edge, faceId } = pickAt(ev);
    if (edge) {
      selectedEdge = edge.edgeIndex;
      showEdgeHighlight(selectedEdge, 0xc4a882);
      opts.onEdgeSelect?.(edge);
      return;
    }
    if (faceId != null) opts.onFacePick?.(faceId);
  }

  // Distinguish click from drag
  let downPos = null;
  renderer.domElement.addEventListener("pointerdown", (ev) => {
    downPos = { x: ev.clientX, y: ev.clientY };
  });
  renderer.domElement.addEventListener("pointerup", (ev) => {
    if (!downPos) return;
    const dx = ev.clientX - downPos.x, dy = ev.clientY - downPos.y;
    downPos = null;
    if (dx * dx + dy * dy < 16) onClickPick(ev);
  });
  renderer.domElement.addEventListener("pointermove", onPointerMove);
  renderer.domElement.addEventListener("pointerleave", () => {
    if (hoverEdge == null) return;
    hoverEdge = null;
    if (selectedEdge == null) showEdgeHighlight(null);
    opts.onEdgeHover?.(null);
  });

  renderer.domElement.addEventListener("dblclick", frameObject);

  function resize() {
    const w = container.clientWidth;
    const h = container.clientHeight;
    camera.aspect = w / Math.max(h, 1);
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
  }

  function frame() {
    controls.update();
    renderer.render(scene, camera);
    requestAnimationFrame(frame);
  }

  // The container, not the window: a warning under the model resizes it too.
  new ResizeObserver(resize).observe(container);
  resize();
  frame();

  /**
   * Draw another model in the mesh's frame in place of the mesh (the sheet
   * mockup's plates and clips); null shows the mesh again. setMesh drops it.
   * Parts with a key can be lit up with highlightAlt.
   * @param {{ parts: { positions: Float32Array, color: number, opacity?: number, key?: string|null, faceId?: number|null }[], lines?: Float32Array, lineColor?: number } | null} model
   */
  function setAltModel(model) {
    if (altObj) {
      modelGroup.remove(altObj);
      disposeObject3D(altObj);
    }
    altObj = null;
    altByKey = new Map();
    if (model) {
      altObj = new THREE.Group();
      for (const part of model.parts) {
        const geo = new THREE.BufferGeometry();
        geo.setAttribute("position", new THREE.BufferAttribute(part.positions, 3));
        geo.computeVertexNormals();
        const opacity = part.opacity ?? 1;
        const mesh = new THREE.Mesh(
          geo,
          new THREE.MeshStandardMaterial({
            color: part.color,
            metalness: 0.02,
            roughness: opacity < 1 ? 0.35 : 0.7,
            side: THREE.DoubleSide,
            flatShading: true,
            transparent: opacity < 1,
            opacity,
            polygonOffset: true,
            polygonOffsetFactor: 1,
            polygonOffsetUnits: 1,
          }),
        );
        mesh.userData.color = part.color;
        mesh.userData.faceId = part.faceId ?? null;
        altObj.add(mesh);
        if (part.key) altByKey.set(part.key, [...(altByKey.get(part.key) ?? []), mesh]);
      }
      if (model.lines?.length) {
        const lg = new THREE.BufferGeometry();
        lg.setAttribute("position", new THREE.BufferAttribute(model.lines, 3));
        altObj.add(new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ color: model.lineColor ?? 0x000000, transparent: true, opacity: 0.6 })));
      }
      modelGroup.add(altObj);
    }
    if (meshObj) meshObj.visible = !altObj;
  }

  /** Tint the alt model's parts with these keys for `ms`, then restore them. */
  function highlightAlt(keys, color, ms) {
    clearAltHighlight();
    altPicked = keys.flatMap((k) => altByKey.get(k) ?? []);
    for (const m of altPicked) {
      m.material.emissive.setHex(0x6a4e00);
      m.material.color.setHex(color);
    }
    altPickTimer = setTimeout(clearAltHighlight, ms);
  }
  function clearAltHighlight() {
    clearTimeout(altPickTimer);
    for (const m of altPicked) {
      m.material.emissive.setHex(0x000000);
      m.material.color.setHex(m.userData.color);
    }
    altPicked = [];
  }
  let altByKey = new Map();
  let altPicked = [];
  let altPickTimer = null;

  return {
    setMesh,
    setAltModel,
    highlightAlt,
    setFocusFaces,
    setPrintRisk,
    setPrintOverlay,
    setSectionPlane,
    setDimensionCallout,
    setSplitPreview,
    setSplitNote,
    setSplitEnabled,
    frameObject,
    camera,
    controls,
    clearEdgeSelection() {
      selectedEdge = null;
      showEdgeHighlight(null);
      opts.onEdgeSelect?.(null);
    },
  };
}

/**
 * @typedef {{ offsets: Uint32Array, points: Float64Array }} EdgePaths
 *   each edge as points along it: edge e's are offsets[e] … offsets[e+1] − 1
 */

/**
 * Line segments (xyz pairs) for edges `which` of `skeleton`: along its
 * `edgePaths` where it has them (a print on a form, where a straight line
 * between the corners runs inside the surface), else one straight between
 * its corners. `edgeOf` names each segment's edge.
 * @param {{ positions: ArrayLike<number>, edges: number[][], edgePaths?: EdgePaths | null }} skeleton
 * @param {number[]} which
 * @returns {{ pts: number[], edgeOf: number[] }}
 */
function edgeSegments(skeleton, which) {
  const pts = [];
  const edgeOf = [];
  const paths = skeleton.edgePaths;
  for (const e of which) {
    const edge = skeleton.edges[e];
    if (!edge) continue;
    if (!paths) {
      const P = skeleton.positions;
      const [a, b] = edge;
      pts.push(P[a * 3], P[a * 3 + 1], P[a * 3 + 2], P[b * 3], P[b * 3 + 1], P[b * 3 + 2]);
      edgeOf.push(e);
      continue;
    }
    const { offsets, points } = paths;
    for (let k = offsets[e]; k + 1 < offsets[e + 1]; k++) {
      const p = k * 3;
      pts.push(points[p], points[p + 1], points[p + 2], points[p + 3], points[p + 4], points[p + 5]);
      edgeOf.push(e);
    }
  }
  return { pts, edgeOf };
}

/**
 * Line segments (xyz pairs) along every line of `paths`.
 * @param {EdgePaths} paths
 * @returns {number[]}
 */
function pathSegments(paths) {
  const pts = [];
  const { offsets, points } = paths;
  for (let e = 0; e + 1 < offsets.length; e++) {
    for (let k = offsets[e]; k + 1 < offsets[e + 1]; k++) {
      const p = k * 3;
      pts.push(points[p], points[p + 1], points[p + 2], points[p + 3], points[p + 4], points[p + 5]);
    }
  }
  return pts;
}

/** XY plate with 10 mm minor / 50 mm major lines, Z = 0. */
function makePlateGrid(halfExtent = 200) {
  const group = new THREE.Group();
  const minor = [];
  const major = [];
  for (let x = -halfExtent; x <= halfExtent; x += 10) {
    const arr = x % 50 === 0 ? major : minor;
    arr.push(x, -halfExtent, 0, x, halfExtent, 0);
  }
  for (let y = -halfExtent; y <= halfExtent; y += 10) {
    const arr = y % 50 === 0 ? major : minor;
    arr.push(-halfExtent, y, 0, halfExtent, y, 0);
  }
  const mk = (pts, color, opacity) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
    return new THREE.LineSegments(
      g,
      new THREE.LineBasicMaterial({ color, transparent: true, opacity }),
    );
  };
  group.add(mk(minor, 0x3a3a42, 0.45));
  group.add(mk(major, 0x5a5a66, 0.85));
  return group;
}
