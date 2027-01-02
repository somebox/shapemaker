# Production: from a shape to the files that make it

Status: Cut and Fold shipped in 0.17.0 (2026-12-11), behind the Build switch in
the Build tab. Panels, printed faces and connectors, is built in 0.20.0; its
test pieces fit, but no whole model has been printed yet (35–46). This file,
begun 2026-10-31 as the design for that release, holds the architecture, the
decisions and their state, and what's left (§5). [SPEC.md](SPEC.md) is binding
for everything else, and doesn't cover them until §1 and §4 move into it.

The research behind it is in
[research/sheet-output.md](research/sheet-output.md). Designs that build today
are in [examples/](examples/).

## 1. The split

A design has two halves, and each stage reads only its own:

| | What it says | Where it lives | Read by |
|---|---|---|---|
| **State** | What the thing is | `state` in a project, the URL hash | `compile()`, `compileShape()` |
| **Job** | How it gets made | `production` in a project, the URL hash's second part | `produce()` |

```text
                  ┌ compileShape(state) ─ skeleton ──────────┐
 state ───────────┤                                          ├─ produce(shape, job)
                  └ compile(state) ─── skeleton + shell ─────┘        │
                     Print needs the shell;                  finishProduction(prod)
                     the others never do                              │
                                                   ┌──────────────────┼───────────────┐
                                             listArtifacts()     summarize()     sheetViews()
                                                files              words          pictures
```

State keys fall into three groups, which `PRINT_KEYS` in `src/schema.js`
draws:

| Group | Keys | Used by |
|---|---|---|
| Shape | base, size, points, seed, separation, jitter, dual, truncate, spike, subdivide, soften, resting face | every process |
| Openings | openings, style, border, fillet | every process |
| Printed shell | depth, wall, wall mode, sides, break out, rounding, quality | Print only |

So a Wall that would fail a print can't fail a laser job, and dragging a
slider in Cut doesn't solidify a shell, in the app or the CLI.

### Layers

Each layer may use the ones above it, never the ones below.

| Layer | Code | Does | Must not |
|---|---|---|---|
| Shape | `compile.js`, `pipeline.js`, `points/`, `dual.js`, … | State to skeleton, and the printed shell | Know about production |
| Sheet engine | `src/sheet/` | Skeleton and options to parts, boards and plates | Know about jobs, files or the DOM |
| Production | `src/production/` | Job to finished production, file list, status words | Touch the DOM, a file system or a viewer |
| Adapters | Web: `main.js`, `sheet-mode.js`, `flat-view.js`, `viewer.js`. CLI: `scripts/shapemaker.mjs` | Input, display, download or write | Compute geometry, or decide what files exist |

`test/production.test.js` enforces these import rules, including that the
adapters reach the engine only through `src/production/`, and that the CLI
writes the same bytes as the library.

### Jobs

A job is plain JSON. `JOB_DEFS` in `src/production/job.js` is the one table of
its settings: default, bounds, label, hint, panel group, and when each
applies. The panel builds its rows from it, the CLI its flags, and
`normalizeJob` checks saved jobs against it, and settings pass straight to the
engine, so a new setting is one row in that table.

```json
{
  "process": "fold",
  "fold": { "join": "sew", "seamMm": 8, "board": "falcon-a1", "…": "…" }
}
```

A saved job writes the process in use out in full, as `state` does, so a later
change of default can't change an existing design; the other processes keep
only what differs from their defaults. Each process keeps its own settings
while another is in use, so switching Build and back loses nothing. An old or
hand-edited job falls back setting by setting; it never fails to open.

### The same workflow, either way

| Step | Web | CLI |
|---|---|---|
| Describe the shape | Panel, link or project file | Project file and/or flags |
| Describe the job | Build and its rows | Project's `production`, and/or flags |
| See what you'd get | Status line, 3D, Flat | `plan` (`--json` for scripts) |
| Accept a fix | The button on the warning | `--fix` |
| Get the files | Files tab | `build`, plus `manifest.json` |
| Keep the design | Save project | `--save=FILE` |

```bash
node scripts/shapemaker.mjs plan docs/examples/cut-dodecahedron-clips.shapemaker.json
```

```bash
node scripts/shapemaker.mjs build --base=cube --diameter=140 --openings=false --process=cut --join=fingers --out=out/cube
```

```bash
node scripts/shapemaker.mjs settings --process=fold
```

Both read `listArtifacts()`, so the Files tab and the CLI can't disagree about
what a design makes or what the files are called. A new output is one entry in
that list and appears in both.

### Adding a process

1. Add its settings to `JOB_DEFS`, its id to `PROCESSES`, and its words to
   `PROCESS_STOCK`.
2. Give `produce()` a branch that returns its result on the production.
3. Add its files to `listArtifacts()` and its lines to `summarize()`.
4. If it draws flat layouts, return them from `sheetViews()`.

The Build switch, CLI, Files tab and project format then follow. The panel
builds its rows from the table; only a new group of rows needs a place of its
own.

## 2. What the mockup showed

Reviewing the prototype on the real app, 2026-10-31, when it was behind
`?sheet`. The pictures are from then: the Export dialog is now the Files tab.

![Cut: the parts assembled in the viewer](images/production-cut-3d.jpg)

| | |
|---|---|
| ![Flat view of a Cut board](images/production-cut-flat.jpg) | ![Fold with Sew on a felt dodecahedron](images/production-fold-sew.jpg) |
| Flat: the first board of an icosidodecahedron, one tab per board. | Fold, Sew: seam allowances, darts and the stitch line. |

![The Export dialog with laser and print files](images/production-export.jpg)

The structure holds up: one switch, rows that swap, Flat beside 3D, one Export
dialog. Changed during this review:

- **The fit strip is its own file, cut first.** It keeps its place in the
  layout, and the model files leave that spot empty, so the sheet stays put
  between the two runs. Only the headless test cuts did this before.
- **Fit reads like the fit strip.** The strip's slots are marked −2 to +2,
  in tenths of a millimetre, but Fit offered Snug, Normal and Loose, so a
  reading couldn't be entered. Fit now offers those five numbers. +1 is the
  old Normal, and the default.
- **Sew always marks its fold lines.** Felt can't be scored, so the row is
  gone for Sew.
- **Score gets a test strip**, since scoring power depends on the machine and
  the stock.
- **Download all is staggered.** It clicked every file in one tick, which
  browsers coalesce or block. Since 0.19.0 each group of files has its own
  download, staggered the same way (31).
- **Print's Sides option Cut is now Through**, so Cut names one thing.

The panel around it was the weak part, and §3 replaced it. One thing the
review found is still wrong:

- **Cut's first impression is a dead end.** Choosing Cut on the default 100 mm
  icosidodecahedron closes 31 of its 32 faces, leaves 40 of 60 edges to glue,
  and offers no fix, because no Border clears a 3 mm clip's arm at that size.
  The warning needs a way out (§5, step 4).

Fixed in 0.17.0:

- Fold's face click also turned the model, because it reused the resting-face
  pick. Now only the net changes.
- Every edit in Cut and Fold built a shell, and a design only a print would
  refuse was refused there too, with the error on a row Cut hides.
- Job edits didn't mark the project modified.

## 3. Decisions for the first release

All of these are settled. "Built" means it's in the app; only the zip (21)
isn't yet. §5 says what else is left.

### What it makes

| # | Decision | Status |
|---|---|---|
| 1 | Three processes on one **Build** switch, at the top of the Build tab: Print, Cut, Fold. Print is the default, so every existing link and project opens as it does now. Four since 0.20.0, with Panels (35). | Locked, built |
| 2 | Every shape works in every process. Shape and Openings don't change with the process, except how Cut divides an opening (8a). | Locked, built |
| 3 | Cut joins: Clips, Ties, Fingers. One choice per design; edges it can't serve fall back and the status line counts them. | Locked, built |
| 4 | Clip options stay, collapsed: Size (Auto, S, M, L), Per edge, Place. | Locked, built |
| 5 | Printed clips ship in the first release, with Width and Print bed. Hybrid laser and print is the distinctive output, and the plates are checked as closed solids. | Locked, built |
| 6 | Place offers **Middle** (loose clips) and **Intersections** (one printed connector at each vertex, a tab for every panel there). A connector prints on the flat side that faces the middle of the shape, so it needs no supports unless its tabs are thin and lean far over, which Cut warns about, and its letter goes there. There is no Weld setting. Middle is the default until a connector has been printed and tried. Changed 2026-12-26 from Corners with Weld off. Since 2026-12-27 a tab follows its panel's corner instead of being a rectangle, so the opening can come closer; wide corners get narrower or plain tabs where that holds more edges. The new shape hasn't been cut or printed. | Locked, built |
| 6a | **Grip** puts teeth on clip tabs, named by the sheet they suit (Off, MDF, Ply, Card) but only a tooth height underneath, so there is still no material library (9). Off by default. Ply's height, 0.35 mm, is from a test in 2 mm plywood (2026-12-27); MDF's and Card's are guesses either side of it, and the grip test is how to choose. For connectors the test's handles carry the design's commonest tab, standing as it prints on a connector. | Built |
| 6b | **Sprues** join the printed parts on a plate; posts under steep tabs are part of them. Off until a plate has been printed. They only add to a plate: every part is the same with and without them. Runners go by the plate's rows since 2026-12-28, one in every gap and a tie at both ends of each row, instead of wherever two parts are closest. So a clip at the end of a row has one hold, where some had two. So a tab leaning over 50° is still cut back below, and its post holds the end; left whole on posts alone, the slicer still asked for supports. Added 2026-12-27. | Built |
| 6c | **Edges** is Square or Sanded. Sanded adds sheet thickness × tan(half of what the dihedral lacks of 180°) to each side, to be taken off the inside, so the inside face and every joint stay where they were. Angles are given from square, as a sander's table is set. Past 45° an edge stays square. Where angles differ they are engraved, and every edge number then sits in a box with its angle outside (2026-12-28). Added 2026-12-27. | Built |
| 6d | **Ease corners** is on by default, at 0.5 mm. Slots for laser-cut clips stay square: the clips' tabs are, and there's no room beside them for a radius. Added 2026-12-27. | Built |
| 7 | Fold joins: Tape, Flaps, Sew. Sew has Allowance and Holes. | Locked, built |
| 8 | One openings rule everywhere: a joint's footprint closes the whole face, never part of it, and the status line offers the Border that opens it. | Locked, built |
| 8a | In Cut, Subdivide divides the opening a face would have undivided, so the border the joints sit in stays the same width all round. Print and Fold divide the face itself. Decided 2026-12-27. | Built |
| 9 | No material library. Sheet thickness, kerf and Fit are the whole model. No laser power or speed. | Locked, built |

### The panel

Chosen 2026-11-01 from four layouts built and measured at phone, sideways,
tablet and laptop sizes, and built for Print. Form, Make and Build were
near-synonyms, Build sat 620 px down the panel, and on a phone the panel hid
the model. Nobody but its author has used it yet, so step 2 of §5 ends with a
test. `src/panel-model.js` draws the tabs.

| Tab | Holds |
|---|---|
| **Shape** | Start, Size, Dual, Truncate, Spike, Subdivide, Jitter. |
| **Openings** | Faces, Outline, Border, Fillet. |
| **Build** | The Build switch, then that process's rows only. |
| **Files** | The file list in its groups, each with its download, the geometry detail, Save, Open, Share. |

| # | Decision | Status |
|---|---|---|
| 10 | Every process-only row lives in Build, so switching process changes one tab. Print's rows are Shell, Wall, Rounding, Sides, Inner wall, Break out, Quality, Rests on, Material and Mass. | Locked, built |
| 11 | Board and Labels are in Build: machine profiles, sheet sizes and Custom. Cut defaults to the Falcon A1, Fold to A4. Each process keeps its own. | Locked, built |
| 12 | Labels: edge numbers on the inside of each pair, with a Labels switch; numbers go on the seam allowance when sewn. | Locked, built |
| 13 | The word in the UI is **Build**; the word in code and files is `process`. | Locked, built |
| 14 | Print's Sides option **Cut** is renamed **Through**. Its stored value was already `through`, so no file changes. | Locked, built |
| 25 | Four tabs on every screen: Shape, Openings, Build, Files. Form and Make go. Each tab's caption shows its current value, so the design stays readable at a glance. | Locked, built |
| 26 | One field replaces the three-column row: label and value above the slider, two side by side, and at least 44 px to touch on a phone. | Locked, built |
| 27 | Status says the result first. The warning and its fix sit under it and stay on screen, cut to two lines; Files lists every warning in full. The tab that holds the cause is marked. The geometry detail moves to Files. | Locked, built |
| 28 | From 900 px wide, the tabs head a 340 px column beside the model. Narrower, the model comes first, then status, the tab's rows, and the tabs under the thumb. Phone sideways, the tabs are a rail between the model and the rows. | Locked, built |
| 29 | Fold shows the face its net centres on where Print shows Rests on. Cut has neither row; clicking a face still works. | Locked, built |
| 30 | Split locks Shape, Openings and Build. Files stays live and lists the two halves. | Locked, built |

### The viewer

| # | Decision | Status |
|---|---|---|
| 15 | 3D shows the real parts assembled. **Flat** joins the viewport toggles; clicking a part goes back to 3D and lights it up. | Locked, built |
| 16 | Print risk, Section and Split hide in Cut and Fold. Section can't cut through plates yet. | Locked, built |
| 17 | Clicking a face in Fold centres the net, and doesn't turn the model. | Locked, built |

### Files

| # | Decision | Status |
|---|---|---|
| 18 | One list of files, in the Files tab, in every process, replacing Export STL, Export SVG and the Export dialog. The Export button beside the status opens that tab. Print goes through `listArtifacts()` too. | Locked, built |
| 19 | Sheet files are SVG in millimetres, one per board, one colour per operation: red cut, blue valley, light blue mountain, black engrave. No DXF. | Locked, built |
| 20 | Files are named `<stem>_<process>_<join>[_<sheet>mm][_boardN \| _fit-strip \| _fold-strip \| _clipsA[-n] \| _connectors[-n] \| _grip-test \| _instructions]`. Connectors took the place of `_corners` on 2026-12-26, with 6. | Locked, built |
| 21 | A group's download makes one `.zip`, from a small store-only writer with no dependency, because a five-file job otherwise trips the browser's multiple-downloads prompt. Stagger stays as the fallback, and is what each group's download does today. | Locked, not built |
| 31 | Two groups: what to try first (Fit test in Cut, Score test in Fold), then Model files: SVGs, STLs, the project and the instructions together. Each has its own download and there is none for everything, so a new Fit fetches the model without the test. Built 2026-12-28. | Locked, built |
| 32 | What to do with the files is a Markdown file among them, not text in the tab. It's left out where there's nothing to say, as in Print, and until every print file is made. Built 2026-12-28. | Locked, built |
| 33 | The project is one of the files, for the app and the CLI. Downloading it is a Save. Built 2026-12-28. | Locked, built |
| 34 | A project file dropped anywhere on the page opens like Open, but not under a Split preview. Built 2026-12-28. | Locked, built |

### Panels

A fourth process, agreed 2026-12-30: the faces and the connectors are all 3D
printed, flat, and put together by hand. It uses Cut's engine. Built in 0.20.0
and checked by computer: the parts are closed solids that go together without
overlapping. The first test pieces were printed on 2026-12-30; no whole model
has been.

| # | Decision | Status |
|---|---|---|
| 35 | **Panels** is a process of its own, between Print and Cut on the Build switch, which changes 1. As a choice inside Cut, about half of Cut's settings wouldn't apply, plywood and PLA would share one Sheet and Fit, and Cut's Build tab, already the longest, would grow. | Locked, built |
| 36 | A panel prints with its outside face on the bed, and its edges at the angle that closes the seam. They then lean inward as they rise, so they need no supports; pockets and numbers open upward; and the outside takes the bed's finish. A small chamfer round the bed side keeps a squashed first layer from holding seams open, and leaves a fine groove along each. | Locked, built |
| 37 | Joints are sized as for 2 mm sheet, whatever the panels' thickness. In Cut they grow with it, which closes 20 of the 32 faces of a 100 mm icosidodecahedron in 3 mm; at this size none closes. Thickness is 2.5 to 6 mm, 3 by default. | Locked, built |
| 38 | **Tabs** is Hidden or Through. Hidden, the default, stops the slot 1 mm short of the outside; the tabs can't then be pushed out again, so it's a choice. | Locked, built |
| 39 | **Plates** is By shape or Together. By shape, the default, gives triangles, pentagons and so on their own files, so each can have its own filament. Connectors always have theirs. | Locked, built |
| 40 | Fit has its own scale here, 0 to 0.4 mm in tenths, read off a printed fit tile. The default, 0.2, is what the first tile gave on a Core One for a smooth tab; a ridged one wanted 0.3. The tile's tabs are a step smaller since 47, which makes that a 0.1. 0.2 stays the default: it lies between the two printers tried. | Locked, built |
| 41 | Two things to print first: the fit tile with its handles, and one corner of the design, a connector with the panels round it trimmed. Each panel is cut square to its seams, 20 mm or more from the corner, so the ends line up. | Locked, built |
| 42 | To be tried first on a Prusa Core One and a Bambu A1 mini, both with a 0.4 mm nozzle. The tile is done on the Core One. The first corner test, on the A1, needed force and its edges didn't line up, which led to 44. The corrected one lined up and went together, but still took some force, which led to 45. With 45 it fits pretty well. On 2026-12-31 both printers made the tile and the same corner test, at Fit 0.2 and Play Normal, which led to 47 and 48. On 2027-01-01 the best slot of a further test was still slightly loose and the next too tight, which led to 49. On 2027-01-02 the A1 mini's corner test with raised holes, at Fit 0.2 and Play Normal, went together but was quite loose, which led to 50. A whole model is still to print, with faces from both. | Test pieces done |
| 43 | Numbers are left off, whatever Labels says, where any panel fits any place for its shape, as in the default design: they would only take print time. Otherwise they are recessed 0.4 mm on the inside. The instructions list which edges take which loose clip, where there is more than one kind. | Built |
| 44 | Parts allow for how they print, not only for their exact shapes. A tab that's snug at a Fit has used all of it, so each wall is taken to grow by a quarter of Fit. A sloping side also stands out by half a layer's step, taken as 0.1 mm of height. So panels stay back from their seams by 0.05 mm, a quarter of Fit and that step, and leaning tabs are thinned by it. The fit tile's tabs lean like the connectors'. Before this, seams and tabs ran into each other once printed, though the exact shapes were clear. Cut's printed connectors don't have it. Built 2026-12-30. The quarter of Fit at the seams went with 48. | Built, seams and edges line up in print |
| 45 | Connectors' tabs, and loose clips', are 0.05 mm smaller on every side than the fit tile's, which is one step of Fit. The tile finds the slot a single tab is snug in, but a panel goes on several at once. The slots don't change, so panels already printed still fit. Built 2026-12-30. The connectors keep this size, but the reason didn't hold: see 47. | Built, fits in print |
| 46 | How much smaller they are is a setting, **Play**, beside Fit: Tighter, Normal or Looser, for 0, 0.05 or 0.1 mm on every side. 50 adds a tighter one. It's for other printers and filaments: the tile sets Fit, then the corner test sets Play. It changes the connectors alone, so trying another prints one connector and not the panels, which a new Fit does. Normal is what has been printed. Agreed and built 2026-12-31. | Built, Normal and Tightest (50) printed |
| 47 | The fit tile's tabs are the size of the connectors' at Normal, so the slot one is snug in is the Fit to set. They were a step larger. With those the Core One's tile said 0.2 and the A1's 0.4, for both tabs; the same corner test, at Fit 0.2, was then loose on the Core One and snapped together well on the A1. So a panel wants about what a single tab does, and the step in 45 had only made up for the A1, whose slots come out 0.2 mm tighter. A reading from a tile printed before this is one step too high. Play is now measured from Normal: Tighter is 0.05 mm larger on every side than the tile's tabs, Looser 0.05 smaller. The connectors haven't changed. Built 2026-12-31. | Built, not printed |
| 48 | Panels stay the same distance back from their seams at every Fit: 0.05 mm and the layers' step. The quarter of Fit in 44 is gone, as outlines turned out to print true: the corner test was made to leave 0.19 mm between faces, and 0.2 was measured on both printers. That gap is now 0.09. Fit changes the slots alone, so faces made at different Fits go in one model, on the same connectors, and faces from two printers can be mixed. The names of the faces' files say which Fit they are. Built 2026-12-31. | Built, not printed |
| 49 | **Raised holes**, on by default with Hidden tabs: a collar round each hole on the inside, and longer tabs. A hidden tab in a 3 mm panel had full contact over only 1.1 mm, as its tip tapers and the hole's mouth is opened, so 0.1 mm of slack let it tip by about 5°. The test pieces that fitted best were 4 mm thick, with 2.1 mm. A hole is now about 4 mm deep in all at every thickness, and contact 2.9 mm. The tab stops 0.4 mm above the floor, two layers, where one blob could fill the 0.2 there was. A collar stands 1 mm or more out from the tab and is at least 0.8 mm thick at its mouth, two lines of a 0.4 mm nozzle. It is lower where the seams close in: 1 mm on a cube, 0.6 on a tetrahedron. There is none on a panel beside a valley narrower than a right angle, where longer tabs would open the seam, or where it would cost a joint. Loose clips' holes stay flat. Parts with and without don't go together, so the files' names say `raised`, and a design saved before 0.22 opens with it off. With it off, connectors and the faces' slots are the same as in 0.20, and the faces only wider by what 48 gives them, so new parts go with printed ones. Agreed and built 2027-01-01. | Built, test pieces fit on the A1 mini with 50 |
| 50 | **Tightest**, a fourth step of Play: tabs 0.05 mm larger on every side than their shape, so 0.2 mm wider in all than Normal's. At Fit 0.2 that leaves 0.1 mm of slack, where Normal leaves 0.3. The A1 mini's corner test with raised holes was quite loose at Normal. Along one joint's long edge, a hole made to be 5.16 mm measured 5.0, and its tab, made to be 4.86, measured 4.4, though that may have been at its tapered tip. Connectors in five sizes, each 0.1 mm wider than the last, were then tried in the same panels. The first was Tighter; the second, this one, fitted "perfectly with a satisfying snap". A tighter Play, not a lower Fit, as it spares the panels. At Fit 0 these tabs are wider than their slots, so they press. Connectors from two steps look alike, so the files that depend on Play carry its name when it isn't Normal. Normal stays the default until the Core One has tried this. Agreed and built 2027-01-02. | Built, test connector fits on the A1 mini |

Left for later: a colour for each face, one 3MF for the whole job, faces split
across two plates, tabs that snap in, and seams held by glue alone. Spiked
shapes were to wait too, but five tried on the computer go together without
overlapping, so they aren't kept out.

### Saving

| # | Decision | Status |
|---|---|---|
| 22 | A project's job is an optional `production` block, kept even by a session that doesn't use it, across Undo too. `formatVersion` stays 1: the block never changes the shape, and older apps ignore it. A project without one opens in Print. | Locked, built |
| 23 | Links carry the job as a second segment after the state, and only when it isn't Print. Today's links stay valid. The segment has the settings of the process in use alone, and follows them as they change, so a reload comes back to the same process; job edits are still no steps for Undo. A link without one opens in Print, or in the process in use when it's put in the address bar of an open app. Built 2026-12-28. | Locked, built |
| 24 | Each process's last settings stay in the browser as a convenience only, like the panel's open groups. | Locked, built |

## 4. Acceptance for the release

Written to move into the spec:

- Every shape and preset in the start chooser builds in Cut and Fold, or says
  why not in a warning that offers a way forward.
- A design built in the app and by the CLI gives byte-identical cut files, on
  any machine. `test/production.test.js` pins this for the examples.
- Without a job, a project or link behaves exactly as it does today.
- A project saved in Cut reopens in Cut, with the same files; so does its link.
- Changing a Cut or Fold setting never rebuilds a shell, and most shapes lay
  out within 0.3 s (1.4 s for a globe).
- Every warning names what to change. A fix, when offered, works.
- Plates pass the mesh check as closed solids, one body per clip.
- The model keeps over a third of a 375 × 667 phone, and over 40% sideways at
  667 × 375. Every control on a phone is at least 44 px to touch.
- With Clips and Advanced open, no tab scrolls at 1280 × 720, and none needs
  more than 2.3 screens on a phone. Measured on the app in every process; Cut's
  Build tab is the tallest, at 2.28 with a warning on screen.
- A new user finds Wall and Border without help.

## 5. Order of work

1. **Test cuts: started.** They need hands. They were meant to gate the
   release, but Cut and Fold shipped before them, so the README says how little
   has been tried. Tried so far: the grip test's printed handles in the fit
   strip's slots, in 2 mm plywood, which set Ply's grip and the length of
   printed tabs
   ([results](research/sheet-output.md#82-clip-finish-and-printed-clips)). Still
   to do, with the files in [examples/test-cuts/](examples/test-cuts/):
   - Paper dodecahedron on A4: does the score strip fold, and does the net
     close?
   - 2 mm plywood, clips: does the fit strip give a reading, and does the
     finished model hold?
   - 2 mm plywood, fingers.
   - A felt seam sample.
   - What came after the plywood test: corner-shaped tabs, sanded edges, eased
     corners, sprues, and boxed edge numbers.
2. **Rebuild the panel: done**, merged 2026-11-02 and shipped in 0.17.0. What's
   left is to try it on a new user and on a real phone.
3. **Ship Cut and Fold: done** in 0.17.0. The app builds the shape alone
   (`compileShapeView()`) in both, job edits mark the project modified, and a
   Fold click or step moves the net's centre (the job's `rootFace`) and leaves
   the model as it rests. The Build rows stay in `sheet-mode.js`: they are
   built from `JOB_DEFS` and Print doesn't use them, so `ui.js` keeps
   Print's.
   Panels came in 0.20.0 and works the same way. Its fit tile and corner test
   fit (42); it needs one finished model printed before the README can say more.
   Fit and Play (46) adjust it to other printers and filaments. The allowances
   in 44 are fixed, and come from a few test pieces. If those two aren't
   enough, a wider Fit or saved settings for each printer and filament come
   next; neither is designed.
4. **Give closed faces a way out: to do.** When no Border opens them, offer the
   size that does, found the same way the Border fix is.
5. **The zip: to do** (§3, 21). Links are done (23).
6. **Promote: partly done.** The release, the README and the changelog are out.
   Left: move §1 and §4 into the spec.

## 6. Later

Not scheduled:

- Vertex hubs as a fourth Cut join.
- DXF, and true nesting (SVGnest) in place of shelf packing.
- Kerf calibration beyond the fit strip.
- Gores for globes; their nets are spidery, and their last 3 edges still
  fall back to whip stitches.
- A printed assembly sheet: which part goes where.
- **Shape numbers instead of edge numbers where panels are identical**, so any
  copy goes in any of its places and nobody hunts for the other 47. Asked for
  2026-12-29, after a rhombicosidodecahedron: 120 edge numbers for 62 panels of
  three shapes. To settle:
  - What an edge says when a panel fits only some ways round. The squares there
    have two edges for triangles and two for pentagons, 0.4 mm apart in size.
    The number of the shape that goes against that edge would tell them apart.
  - What counts as identical: outline, slots, sanding and neighbours, turned but
    not flipped, within a tolerance. Those squares differ by up to 0.19 mm in how
    their corners are eased, and by nothing else that matters.
  - When to keep edge numbers: most panels differ, or the shape numbers would
    allow a wrong assembly.
- Section through the assembled plates.
- Material presets, if a real workflow asks for them.
