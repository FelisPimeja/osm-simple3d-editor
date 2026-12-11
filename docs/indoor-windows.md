# Windows on floor plans

The point tool's flyout offers Point, Door and Window. Choosing Window starts wall placement; the main button and X reuse the selected mode. Point retains the original automatic door/entrance/POI behaviour.

Windows are OSM nodes with `window=yes` and the selected `level`, without door or entrance tags. The properties panel exposes `window:width`, `window:height`, `window:breast`, `window:shape`, `window:top:shape`, `window:material` and `window:panes`. The sill (`window:breast`) is measured from the selected floor; omitted dimensions use the existing window defaults.

Placement, snapping, copying, movement, width changes, deletion and undo use the existing opening machinery. Polygon walls use the same persistent wall fragments and connector as doors. For rendering, the window footprint is reunited with the wall, then cut only between sill and lintel; the opening extends through both wall faces and the room boundary behind it. Reveals connect the faces, and the existing window outline/pane functions provide shaped openings and glazing. Window openings also cut the building shell in floor-plan mode, independently of the optional facade-window graphics setting.

Room doorway expansion remains strictly door-only. A window never expands a room into the wall, including a window with `window:breast=0`.

Checks:

```sh
node --test scripts/indoor-windows.test.mjs scripts/solid-wall-doors.test.mjs scripts/indoor-door-tags.test.mjs scripts/room-doorway-footprint.test.mjs
node scripts/opening-menu.browser.test.mjs
npm run build
```
