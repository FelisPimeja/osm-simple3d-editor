# OSM Simple 3D Editor — plugin format

This document describes how plugins for [OSM Simple 3D Editor](https://github.com/FelisPimeja/osm-simple3d-editor) are built. It is meant for people and for AI agents: everything needed to write a valid plugin is on this page.

Plugin API version: **1**.

## Kinds of plugins

| Kind | Contents | Where it lives | Who can add it |
|---|---|---|---|
| Custom | JSON manifest, optionally plus a code module next to it | Any public GitHub repository or any https URL | Any user, by link (Settings → Personal settings → Plugins… → Custom) |
| Official | JSON manifest, optionally plus a code module | `src/plugins/catalog.json` in the editor repository | Accepted by pull request after review |

Only the official list is reviewed and shown in the plugins menu. Anything added by link is unreviewed. A custom plugin may still run code (see [Code in custom plugins](#code-in-custom-plugins)): this lets authors develop and test a plugin before it is accepted. The OSM access token is stored in the page, so such code has full access to the user's OSM account. Before adding a custom plugin with code, the editor shows a clear warning and asks the user to confirm.

Plugins are enabled only on the OpenStreetMap server (not on OpenHistoricalMap or OpenGeofiction).

## Manifest

A plugin is a JSON object:

```json
{
  "id": "my-region-imagery",
  "apiVersion": 1,
  "version": "1.0.0",
  "name": "My Region Orthophoto",
  "description": "Orthophoto of My Region, 2024, 10 cm. Permitted for tracing in OSM.",
  "homepage": "https://wiki.openstreetmap.org/wiki/My_Region_Orthophoto",
  "imagery": [
    {
      "id": "ortho2024",
      "name": "My Region Orthophoto 2024",
      "tiles": ["https://tiles.example.org/ortho2024/{z}/{x}/{y}.jpg"],
      "tileSize": 256,
      "maxzoom": 20,
      "attribution": { "text": "© My Region Mapping Agency", "url": "https://example.org/" }
    }
  ]
}
```

### Top-level fields

| Field | Required | Rules |
|---|---|---|
| `id` | yes | `^[a-z0-9][a-z0-9_-]{0,39}$`, unique among plugins. |
| `apiVersion` | yes | Must be `1`. A plugin with another value is rejected. |
| `name` | yes | Shown in the plugin list. Up to 80 characters. |
| `version` | no | Free text up to 20 characters, e.g. `1.0.0`. |
| `description` | no | Up to 300 characters. Write it in English. |
| `homepage` | no | `https://` URL, shown as a link. |
| `imagery` | see below | Array of imagery layers (up to 20). |
| `module` | no | Code module: for official plugins see [Code modules](#code-modules), for custom ones [Code in custom plugins](#code-in-custom-plugins). |

A plugin must contain at least one imagery layer or a `module`.

### Imagery layer fields

Each layer appears as a radio button in the "Map layers" menu, after the built-in imagery.

| Field | Required | Rules |
|---|---|---|
| `id` | yes | Same pattern as the plugin `id`, unique within the plugin. |
| `name` | yes | Shown in the layers menu. Up to 80 characters. |
| `tiles` | yes | 1–4 `https://` URL templates. Each must contain `{z}`, `{x}` and `{y}` (XYZ), or `{quadkey}`, or `{bbox-epsg-3857}` (WMS GetMap in EPSG:3857). Non-https templates are dropped. |
| `tileSize` | no | `256` (default) or `512`. |
| `maxzoom` | no | Last zoom with real tiles, 1–24, default 19. Deeper zooms are upscaled. |
| `attribution` | yes | Plain string, or `{ "text": "...", "url": "https://..." }`. HTML is not allowed: it is shown as text. |
| `viewOnly` | no | `true` if the licence does not allow tracing for OSM. The menu then shows "(view only)". |

A WMS layer example:

```json
{
  "id": "cadastre",
  "name": "Cadastre (WMS)",
  "tiles": ["https://wms.example.org/service?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=parcels&STYLES=&CRS=EPSG:3857&BBOX={bbox-epsg-3857}&WIDTH=256&HEIGHT=256&FORMAT=image/png&TRANSPARENT=true"],
  "attribution": "© Example Cadastre"
}
```

### Licensing

Add only imagery that you may use. Imagery for tracing must be permitted for OSM: an entry in the [editor-layer-index](https://github.com/osmlab/editor-layer-index) with `permission_osm: explicit`, or written permission from the owner documented on the OSM wiki. Anything else needs `"viewOnly": true`. The tile server must allow cross-origin requests (CORS) from browsers.

## Publishing a custom plugin

1. Create a public GitHub repository.
2. Put the manifest at its root as `simple3d-plugin.json`.
3. Create a tag, e.g. `v1.0.0`.
4. In the editor: Personal settings → Plugins… → Custom, enter `user/repo@v1.0.0` (or `https://github.com/user/repo`, or `https://github.com/user/repo/tree/v1.0.0`).

The editor loads the manifest through jsDelivr: `https://cdn.jsdelivr.net/gh/user/repo@v1.0.0/simple3d-plugin.json`. Pin a tag: a link without one follows the default branch, and jsDelivr caches it for up to a week.

Any https link to a `.json` manifest also works if the server sends CORS headers.

The list of enabled plugins (official ids and custom links) is saved in the user's OSM profile and restored on other devices.

## Adding a plugin to the official list

1. Fork [FelisPimeja/osm-simple3d-editor](https://github.com/FelisPimeja/osm-simple3d-editor).
2. Append the manifest object to the `plugins` array in `src/plugins/catalog.json`.
3. For imagery, put a link proving the OSM permission (wiki page or editor-layer-index entry) in `homepage` or in the pull request description.
4. Check locally: `npm install`, `npm run dev`, then enable the plugin in Personal settings → Plugins… and look at the layer. `npx tsc --noEmit` must pass.
5. Open a pull request titled `Plugin: <name>` that says what the plugin adds, the area it covers, and the licence.

Invalid catalog entries are skipped, with a warning in the browser console.

## Code modules

An official plugin may set `module`, in one of two forms:

- **External module (preferred):** `https://cdn.jsdelivr.net/gh/<owner>/<repo>@<full 40-character commit SHA>/<file>.js`. The code lives in its own repository. Content at a full commit SHA never changes, so users run exactly the reviewed commit. To release a new version, push it to the plugin repository and open a pull request that updates the SHA in `catalog.json`. Example: [osm-simple3d-yandex-panoramas](https://github.com/FelisPimeja/osm-simple3d-yandex-panoramas).
- **Bundled module:** a name, `"module": "<name>"`, for `src/plugins/<name>.ts` in the editor repository.

Either way, the module is a plain ES module loaded when the plugin is enabled:

```js
export function activate(api) {
  // ...
  return () => { /* optional cleanup when the plugin is disabled */ };
}
```

`PluginApi` (version 1):

| Member | Purpose |
|---|---|
| `apiVersion` | `1` |
| `createStatusIndicator(name)` | Create an owned row in the editor status bar, alongside API loading. Returns `{ set({ text, state?, detail? }), clear() }`. States: `loading` (pulsing, persistent), `ready` (hides after 2 seconds), `idle` (hides after 6 seconds), `error` (persistent). `detail` is the tooltip. Identical messages do not reopen an expired row. Clear when the layer is hidden; the row is removed automatically on plugin disable. Feature-detect this method for older editors. |
| `onBuildingChange(cb)` | Subscribe to focused-building snapshots `{ key, surroundingsShown, polygons: [{ outer, inners }] }` in longitude/latitude, or `undefined` outside building mode. Called on subscription, focus changes, Show Surroundings toggles and committed geometry edits (including undo/redo); removed on plugin disable. |
| `addPointCloudOverlay()` | Create a view-only 3D point cloud in the building renderer. See below. |
| `addOverlayAction(id, label, click)` | Add an action button to Plugin layers. IDs are scoped to the plugin; repeated IDs are ignored. The button is removed on disable. Feature-detect this method for older editors. |
| `addOverlayToggle(id, label, title, onChange, settings?)` | Add a checkbox to "Plugin layers". Optional `{ el, title, filtered, sync? }` adds collapsible per-layer settings with a modified-state indicator. Returns `{ set(on), setAvailable(available) }`; removed on disable. `setAvailable(false)` hides an unchecked layer and closes its settings. Checked layers stay accessible outside coverage so the user can turn them off; availability does not change the enabled state. |
| `createOffsetSettings({ getOffset, onChange, vertical? })` | Standard layer offset fields and reset, shared with imagery. Offsets are `{ east, north, up? }` in metres. Returns the settings object accepted by `addOverlayToggle`; `vertical: true` adds elevation. |
| `isTerrainEnabled()`, `setTerrainEnabled(on)` | Read or change the editor terrain preference; updates its normal control and persistence. |
| `onTerrainChange(cb)` | Subscribe to terrain preference updates; removed on plugin disable. |
| `lang` | UI language: `'ru'` or `'en'`. Plugins keep their own strings. |
| `tr(text, params?)` | Translate an editor UI string (Russian source strings, see `src/i18n`). |
| `registerPhotoService(service, label, title)` | Add a street-level photo layer based on vector tiles of points to "Photos and panoramas". `service` implements `PhotoService` from `src/view/street-photos.ts`; see `src/view/panoramax.ts`. |
| `addPhotoToggle(id, label, title, onChange)` | Add a checkbox to "Photos and panoramas" for a service the plugin shows by its own means. The state is remembered; `onChange(true)` is also called on start if the box was ticked. Returns `{ set(on) }`. |
| `onMapClick(cb)` | `cb([lng, lat], { onObject, zoom })` on a map click outside tools, after checking rendered photo points from all enabled services. Return `true` if the plugin handled the click. `zoom` is the current MapLibre camera zoom (useful for hitting raster overlay symbols). `onObject` is true when the click hits a building or another editor object; leave those clicks to selection unless the user clicked an overlay symbol over it. |
| `openPanel(title, options?)` | With `{ dock: 'right' }`, creates an independent standard panel in the right column, using normal collapse/accordion behaviour and shared `.panel-form` styles. Collapse preserves content and does not close it. Without options: the shared photo window used by Mapillary, Panoramax and panorama plugins. Opening it replaces the previous viewer and calls its `onClose` handlers; position and size remain the same for all services in the current editor session. Each viewer receives its own body, so late work from a closed viewer cannot replace the current content. Returns `{ body, setTitle(t), close(), onClose(cb) }`; put your content into `body`. |
| `setViewCone({ lngLat, azimuth, fov? })` | Show the viewing direction on the map (azimuth in degrees from north). Call with no argument to remove it. |
| `addRasterOverlay({ attribution, minzoom?, maxzoom, loadTile })` | Add a raster coverage overlay. `loadTile(z, x, y, signal)` returns a PNG/JPEG `ArrayBuffer` in Web Mercator (256 px). Returns `{ setVisible(on) }`; initially hidden, restored after style changes, removed when the plugin is disabled. Requests are aborted through `signal`. |
| `addPointOverlay({ attribution, iconSvg, minzoom?, loadPoints, onClick })` | Add upright point symbols from GeoJSON. `loadPoints([west, south, east, north], zoom, signal)` returns a FeatureCollection; point properties include `id` and optional `height` (metres above ground). `onClick(id)` runs when the rendered icon is clicked, before building selection and generic `onMapClick` searches. Returns `{ setVisible(on) }`; requests cancel when the view changes or the layer is disabled. Restored after style changes and removed with the plugin. |
| `registerSource({ kind, name, isActive })` | Register a reference source sampled when an OSM data operation commits. `isActive()` must report whether the layer/content is currently available to the mapper. Returns an idempotent unregister function and is also cleaned up on plugin disable. Use a stable public dataset name, without private file paths or URLs. Feature-detect on older editors. |
| `markUsed(kind, name)` | Explicitly record a changeset source immediately (legacy API). `imagery` and `street` retain their existing mapping; `lidar` and other kinds use `source:<kind>`. Prefer `registerSource` for layer-based sources so browsing alone does not count as usage. |

Everything a plugin registered (imagery, photo layers, toggles, click handlers, windows, the cone) is removed automatically when the plugin is disabled.

## Code in custom plugins

A custom plugin may set `"module": "plugin.js"`: a path next to the manifest (letters, digits, `-`, `_`, `/`, ending in `.js` or `.mjs`). It is loaded from the same place as the manifest: for a GitHub link, the same repository and ref, `https://cdn.jsdelivr.net/gh/owner/repo@ref/plugin.js`; for an https link to a manifest, the same directory. Code from anywhere else is ignored. The module uses the same `activate(api)` interface as official modules.

- Before adding such a plugin, the editor warns that it is unreviewed and gets full access to the user's OSM account, and adds it only if the user confirms. The list marks it "runs code · full access".
- Any ref works, including a branch (`owner/repo@main`), which is convenient while developing. jsDelivr caches branches for up to 7 days; to pick up a new push at once, open `https://purge.jsdelivr.net/gh/owner/repo@main/plugin.js` and `.../simple3d-plugin.json`, then re-add the plugin. Tags avoid the cache problem.
- When the plugin is ready, propose it for the official list (see [Adding a plugin to the official list](#adding-a-plugin-to-the-official-list)) with the module pinned to a commit SHA.

## Source of truth

- Manifest validation: `parseManifest` in [`src/plugins.ts`](../src/plugins.ts).
- Official list: [`src/plugins/catalog.json`](../src/plugins/catalog.json).

## Point clouds (prototype extension, API 1)

Feature-detect `api.addPointCloudOverlay` when supporting older editor builds. The editor accepts decoded points; file parsing and projection belong to the plugin.

```js
const cloud = api.addPointCloudOverlay();
cloud.setData({
  origin: [-5.12, 55.54, 6], // longitude, latitude, scene altitude in metres
  positions: new Float32Array([0, 0, 0, 10, 0, 5]), // local east, north, up in metres
  colors: new Uint8Array([255, 0, 0, 0, 255, 0]), // optional RGB, sRGB bytes
});
cloud.setOffset([1, -2, -6]); // east, north, up in metres; does not alter source buffers
cloud.setPointSize(2); // fixed CSS pixels, clamped to 1–20
// Or a physical footprint projected separately for each point:
cloud.setPointSize({ mode: 'adaptive', diameter: 0.24, minPixels: 2, maxPixels: 16 });
cloud.setVisible(true);
cloud.fit(); // fit the horizontal extent on the map
// cloud.clear(); // release buffers; the handle can be reused
```

`setData` replaces the previous cloud and releases its GPU resources. Up to two million points per handle; positions and colours must have equal lengths divisible by three. Coordinates must be finite. The renderer retains the supplied arrays: do not modify them after passing them in. Project large source coordinates in float64 and subtract a local origin **before** converting to float32. The local XY convention uses Web Mercator distances divided by the origin's metres-to-Mercator scale; this preserves placement across the extent. Z is physical metres.

For streaming sources, feature-detect `cloud.setChunk` and `api.onViewChange`. `setChunk(id, data)` adds or replaces an independently disposable block; `removeChunk(id)` immediately frees that block's CPU/GPU geometry. `setChunkVisible(id, on)` hides cached blocks without deleting them. Source visibility, offsets and point sizing apply to every block, including new ones. The two-million-point limit is aggregate, with at most 256 data blocks per handle. `setData` replaces all blocks; `clear` frees all of them. `fit([west, south, east, north])` can show the full source extent before loading its points.

```js
api.onViewChange(view => {
  // view.matrix: column-major Mercator-world → homogeneous clip transform
  // view.width/height: CSS pixels; view.zoom: map zoom
  // view.bounds: [west, south, east, north]; view.center: [lng, lat]
  // Debounce work, select visible hierarchy nodes, then fetch/decode in the plugin.
});
cloud.setChunk('node-0', { origin, positions, colors });
cloud.setChunkVisible('node-0', false);
cloud.removeChunk('node-0');
```

Current builds also include geographic `bounds` and `center` for dataset discovery without inverting the clip matrix. These fields are optional when typing against older builds; feature-detect them before starting automatic tile discovery.

View updates include camera movement, pitch, resize and terrain camera changes; identical snapshots are suppressed. Listeners are removed when the plugin is disabled. The editor supplies rendering and camera state only; HTTP Range, hierarchy/LOD selection, bounded caches and decoding remain in the plugin. A plugin should enforce a smaller memory budget than the API's absolute resource limits and account for in-flight decoding.

Altitudes use the editor scene's datum: the flat map has ground at zero; with terrain, ground uses the selected DEM heights. The API does not transform vertical datums or drape points onto terrain. Use a manual Z offset when necessary. Rendering shares the building depth transform and remains visible when building opacity is zero. In wireframe mode, point clouds are drawn before the invisible building depth pass, so building volumes do not occlude points inside or behind them; building edges are drawn afterwards. Point-to-point depth testing is retained. At intermediate building opacity the buildings are composited separately, so mutual depth occlusion is approximate. Clouds are rendered at the editor's 3D zoom levels. Displayed point-cloud coordinates are available to the shared **LiDAR points** snap type (enabled by default, 3 CSS pixel radius). Tape measure and geometry tools, including push/pull, use these exact coordinates with current XYZ offsets, category filters and footprint clipping. Hidden layers/blocks and discarded points are excluded. The snap-type menu, global snapping switch and temporary Alt suspension apply. Point clouds do not participate in object selection, undo or OSM geometry uploads. Changeset attribution is separate: plugins can register a reference source; no source tags are added to individual OSM objects. Visibility is initially on. All cloud resources are removed when the plugin is disabled.

File loaders, projection libraries, controls, sample data and their tests live in the separate [osm-simple3d-lidar](https://github.com/FelisPimeja/osm-simple3d-lidar) repository. The editor only supplies the point-cloud rendering API and overlay controls. Install the plugin as a custom plugin using the instructions in its README; it requires an editor build with this API extension.

LiDAR 0.7.13 places **Open Lamlash Sample** inside **Lidar data from file** settings, beside **Add LAS/LAZ file**. The button is available before a file is selected and still creates an independent sample layer. Local-file cloud controls appear after selecting a file. Point categories and offsets have collapsed sections. Regional coverage layers keep their own toggles; manual URL/index source selection has been removed from the plugin interface. The sample button no longer requires `addOverlayAction`; the API remains available to other plugins. Since LiDAR 0.7.14, enabling any local, regional or sample layer automatically enables the editor’s 3D terrain, including when restoring enabled layers after reloading. Hiding a LiDAR layer leaves terrain enabled.

### Point-cloud appearance

`cloud.setAppearance({ colorMode: 'classification' | 'height', heightRange?: [min, max], edl?: boolean })` changes display uniforms without replacing point buffers. The default is classification colouring with EDL off. Height mode uses interpolated Viridis colours; Z is the source elevation plus the layer’s vertical offset, in metres in the scene datum. Fixed bounds must be finite and increasing; out-of-range values clamp to the endpoint colours. This is not height above ground and does not transform vertical datums.

Without fixed bounds, the editor estimates the 2nd–98th percentile from at most 8,192 displayed points across the entire overlay, accounting for category/footprint filters and block visibility. Every block shares one range, so tile origins do not produce colour seams. `cloud.getHeightRange()` returns a copy of the effective range or `undefined` if the automatic range has no displayed data. Camera movement alone does not recalculate it; loading, filtering, offsets and block visibility can change it. The plugin can store fixed limits to keep colours stable across streaming and reloads.

EDL (Eye-Dome Lighting) adds a packed log-depth prepass for each enabled layer, then shades its points using neighbouring depth samples. It works with classification or height colours and reuses a single RGBA8/depth render target per renderer, sequentially across layers. The map/building depth buffer is preserved, including the wireframe draw order. EDL respects point footprints, clipping and category filters. It adds a rendering pass and a viewport-sized GPU target outside the plugin’s point-data budget; targets resize with the canvas and are freed when no EDL owners remain or the renderer is removed. No floating-point colour-buffer extension is required.

Feature-detect both methods on older editors. The LiDAR settings disable these controls with an update notice when the editor lacks the appearance API.

### Changeset source registration

Source tracking lives in `src/edit/changeset-sources.ts`; it is independent of plugins, rendering and upload transport. Built-in imagery, the open street-photo viewer and visible custom underlays use the same tracker as registered plugin sources. Ordinary browsing, layer toggles, measurements, previews, undo/redo, restoring edits and saving baselines do not sample registered sources. New data operations, including merged geometry operations, do. The retained set is cumulative for the editing batch; undoing an edit does not remove a previously recorded source.

`kind: 'imagery'` writes `source=aerial imagery`; `street` writes `streetlevel imagery`; `custom` writes `custom imagery`. These legacy categories share `imagery_used`. Other lowercase kinds (letters, digits, `_` and `-`, up to 40 characters) write `source=<kind>` plus `source:<kind>=<dataset names>`: for example `source=lidar` and `source:lidar=Environment Agency England LiDAR 2022`. Multiple categories and datasets are deduplicated and separated with semicolons. Tag values are bounded to 255 characters; names are normalized as plain text.

```js
const stopSource = api.registerSource?.({
  kind: 'lidar',
  name: 'Environment Agency England LiDAR 2022',
  isActive: () => enabled && cloud.hasVisibleData(),
});
// Optional explicit cleanup; plugin disable also unregisters it.
stopSource?.();
```

`cloud.hasVisibleData()` reports whether the cloud has nonempty, visible geometry after layer/block visibility, category filtering and footprint clipping. It does not test the current camera frustum or occlusion. Feature-detect this method on older editors. An inactive or unregistered source is no longer sampled, while evidence already recorded for pending edits remains. Callback failures are isolated from editing.

Recorded sources are included in autosave and copied-edit snapshots. They survive failed uploads and remain for outstanding edits after partial uploads. A completed upload or an explicit session reset clears the accumulated set while keeping source registrations. Old saved edits without source metadata restore normally, without inventing their earlier sources. The legacy `markUsed` method remains an immediate explicit report for existing plugins.

### Docked controls and layer alignment

Use `api.openPanel(title, { dock: 'right' })` for editor tools and data panels; the default floating photo window remains available for photo viewers. Populate its `body` using standard `hint`, `panel-note`, `server-line`, and `panel-actions` classes rather than inline layout styles. The host provides panel text, link, input and button styling. `close()` removes the panel and invokes `onClose`; collapsing its header does not invoke `onClose`.

```js
let offset = { east: 0, north: 0, up: 0 };
const settings = api.createOffsetSettings({
  vertical: true,
  getOffset: () => offset,
  onChange: value => {
    offset = value;
    cloud.setOffset([value.east, value.north, value.up ?? 0]);
  },
});
api.addOverlayToggle('cloud', 'Point cloud', '', on => cloud.setVisible(on), settings);
```

Offsets are owned by the plugin. The standard fields, reset button, disclosure arrow and changed-state indicator are supplied by the editor. Offer `setTerrainEnabled(true)` as a user action when `isTerrainEnabled()` is false; subscribe through `onTerrainChange` to keep that offer current. Changing terrain does not change the cloud's manual offsets or vertical datum.

### Automatic point size

`setPointSize(number)` selects the fixed-pixel mode and preserves its value through camera changes. Pixels are CSS pixels on both standard and high-DPI displays. `setPointSize({ mode: 'adaptive', diameter, minPixels?, maxPixels? })` selects a physical diameter in scene metres, projected using each point's local-to-clip matrix. The defaults are 2–16 CSS pixels; limits must satisfy `1 <= minPixels <= maxPixels <= 64`. Rendering also respects the GPU's hardware point-size limit.

Automatic footprints are circular, depth-tested, and grow as the camera approaches. The projection accounts for camera pitch and per-point perspective distance; no zoom-only multiplier is used. Size mode is retained when replacing or clearing cloud data. Density estimation belongs to the plugin: pass a diameter appropriate to the displayed points (or a future LOD node), rather than changing the cloud's coordinates or generating extra points. At extreme close-up the maximum footprint size can still leave gaps where source data is sparse.

Point clouds support `cloud.setClip({ polygons: [{ outer, inners }], buffer })`: a horizontal metre buffer of geographic polygons. Point centres outside the buffered union are hidden, including courtyard interiors beyond the buffer. Manual XY offsets and new blocks are respected. `cloud.setClip()` restores all points. Clipping only changes the render index, retaining cached geometry; it does not reduce source fetches or count against fewer resident points.

`PluginBuilding.surroundingsShown` reports the focused scene’s Show Surroundings state. It is optional for compatibility with older builds. Point-cloud plugins can clip to the building when false and restore surrounding points when true.

### Point classification filters

Point data may include `classifications: Uint8Array`, one LAS class code per point (0–255). Missing classifications are treated as class 0. Feature-detect `cloud.setHiddenClasses` and call `cloud.setHiddenClasses([3, 4, 5])` to hide vegetation, or `cloud.setHiddenClasses([])` to restore all classes. Filters intersect building clipping, follow new/replaced blocks and offsets, and survive `clear`. They retain source buffers and do not change resident-point budgets or trigger downloads.

LiDAR data is enabled by default, including for existing installations and profiles. Users can disable it in Plugins; explicit opt-outs are stored locally and synchronized as `!lidar-prototype` in `simple3d:plugins`. Older profiles without this marker receive the default. Its module is pinned to the full commit SHA of release 0.7.14; future plugin releases must update this catalog pin separately.

Enabling the plugin loads its code and the three regional coverage indexes, creates layer controls, and checks coverage at the map centre as the camera changes. Point downloads and decoding start only after a layer is enabled (previously enabled LiDAR layers are restored). This has a small startup, memory and camera-update cost even without displaying points; it is not zero overhead. Regional layer availability follows the map centre, rather than intersection with the entire viewport.

Adaptive sizing now also caps footprints using a bounded screen-space density sample of displayed points, after clipping and class filtering. The density cap is at most 6 CSS pixels and respects `minPixels`; pass `screenDensity: false` to retain physical-only sizing. Fixed-pixel sizing is unaffected. Density is recomputed when camera, viewport or displayed geometry changes, rather than for every unchanged frame.
