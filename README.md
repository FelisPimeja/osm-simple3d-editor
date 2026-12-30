# OSM Simple 3D Editor

**English** · [Русский](README.ru.md)

A browser-based 3D building editor for OpenStreetMap, following the [Simple 3D Buildings](https://wiki.openstreetmap.org/wiki/Simple_3D_Buildings) tagging scheme.
It also works with OpenHistoricalMap and OpenGeofiction.

Open the editor: https://felispimeja.github.io/osm-simple3d-editor/

Usage statistics (changesets, users, edited keys; updated daily): https://felispimeja.github.io/osm-simple3d-stats/

![3D view of Burgos city centre: buildings, the cathedral, trees](docs/images/city-3d.jpg)

## Features

- 3D view of buildings and building parts on a MapLibre map, with roofs (flat, pyramidal, gabled, hipped and more).
- Tag panel for `height`, `min_height`, `building:levels`, `building:min_level`, `roof:*` and colours, with undo/redo and a before/after diff.
- Single-building mode: open one building in its own scene and edit its parts.
- Geometry tools: draw polygons, split, extrude and move, with SketchUp-like snapping and guides. The **LiDAR points** snap type uses a precise 3 px target for the tape measure and geometry tools, including push/pull; it respects point-cloud visibility, category filters and XYZ offsets.
- `type=building` relations: create them and manage their members.
- Indoor floor plans following the [Simple Indoor Tagging](https://wiki.openstreetmap.org/wiki/Simple_Indoor_Tagging) scheme: view levels in 3D and draw and edit rooms, corridors, areas, walls (as lines or, for thick walls, as `area=yes` polygons), columns and doors. Tools include split, merge, offset, a wall buffer and tracing along existing outlines; levels come from `level` and `repeat_on`.
- Validator with automatic fixes, and a changeset comment generator.
- Each changeset records the interface form factor in `editor:mode` (`desktop`, `tablet` or `mobile`; several joined with `;` if the mode changed between uploads). Nothing else about the device is sent.
- Basemaps: satellite imagery and OSM GPS traces, with imagery offset and opacity.
- Upload via OAuth 2.0 directly to the OSM API, no backend required. Data can also be read from a locally running JOSM.

![Level plan of a shopping centre in building mode: rooms, walls, doors and POIs](docs/images/indoor-plan.jpg)

## Open from OpenStreetMap

The [osm-open-simple3d.user.js](userscripts/osm-open-simple3d.user.js) userscript adds **Simple3D Editor** to the top menu on openstreetmap.org, immediately after **About**. Install it in Tampermonkey or another userscript manager. It opens a new tab with the current map position and zoom, or links directly to the object on way and relation pages (`?edit=w123` / `?edit=r456`). Node pages use the current map view. The menu also works when navigating without a full page reload.

## Open from OSMCha

The [osmcha-open-simple3d.user.js](userscripts/osmcha-open-simple3d.user.js) userscript adds **Simple3D Editor** to the **Open with** menu on an OSMCha changeset page. Install it in Tampermonkey or another userscript manager and allow requests to `api.openstreetmap.org`. The script reads the changeset bounds from the OSM API and opens the editor with a `#zoom/lat/lon` link. If the changeset has no bounds, the item says the location is unavailable. On [OpenHistoricalMap's OSMCha](https://osmcha.openhistoricalmap.org) it reads the bounds from the OHM API (allow requests to `www.openhistoricalmap.org`) and opens the editor with OHM as the server (`?server=ohm`) at the date when most of the changed features exist (by `start_date`/`end_date`, buildings first; `&date=`), so the edits are visible.

## Open from F4map and indoor=

The [f4map-open-simple3d.user.js](userscripts/f4map-open-simple3d.user.js) and [indoorequal-open-simple3d.user.js](userscripts/indoorequal-open-simple3d.user.js) userscripts add a **Simple3D Editor** button to the lower-left corner of [F4map](https://demo.f4map.com) and [indoor=](https://indoorequal.org). The button opens the editor in a new tab with the current map position and zoom (`#zoom/lat/lon`); from F4map it also carries the camera heading and tilt (`#zoom/lat/lon/bearing/pitch`). The indoor= level is not passed: the editor only opens a level together with a building (`?edit=`).

## Interface languages

Russian and English. The language is chosen in the settings panel; on first launch it follows the browser and system language
(Russian for `ru`, English otherwise).

UI strings are written in Russian in the code via `tr('…')` / `trn(n, '…')` (see `src/i18n/index.ts`) and serve as
translation keys. Dictionaries are flat JSON files in `src/i18n/locales/`: `ru.json` is generated from the code
with `npm run i18n:extract`, while `en.json` contains the English text. `npm run i18n:check` verifies that the English text is
complete, has no extra strings, and that `{…}` placeholders match. Strings with a number contain plural forms separated by `|`
(Russian: forms for 1, 2, 5; English: forms for 1 and other).

The Transifex project configured in [`.tx/config`](.tx/config) uses English as its source language and Russian, German, and French as target languages. Russian phrases remain the JSON keys; their English values in `en.json` are the Transifex source text. [`.tx/config`](.tx/config) maps the `Editor interface` resource to these files. Install the [Transifex CLI](https://developers.transifex.com/docs/cli) and load `TX_TOKEN` from the ignored `.env.local` into your shell (`set -a; . ./.env.local; set +a`). After changing UI strings, run `npm run i18n:extract`, add the English text for any new keys to `en.json`, and check with `npm run i18n:check`. Then run `tx push -s` to upload English source text and `tx push -t -l ru` to upload the generated Russian translations. To review community translations, run `tx pull -t -l de,fr`, inspect the changed JSON files, and run `npm run i18n:check`. Never commit the token. To offer German or French in the app, also add the downloaded dictionary to `src/i18n/index.ts` and update its language list and locale handling.

## Development

```sh
npm install
npm run dev     # local dev server (Vite)
npm run build   # type check and production build
```

Bundled data from other projects (imagery catalog, iD tagging schema, 3dmr transforms) is refreshed by hand: see [docs/maintenance.md](docs/maintenance.md).

## AI assistance

This project is developed with AI assistance. Most of the code, documentation and translations were written with [Claude](https://claude.ai/) (Anthropic) via Claude Code, under the direction of the project maintainer, who designs the features, reviews and tests the changes, and is responsible for every commit. Commits made with AI help carry a `Co-authored-by: Claude <noreply@anthropic.com>` trailer.

Edits uploaded to OpenStreetMap and other map projects with this editor are made by human mappers; the editor does not generate map data on its own.

## License

The code is distributed under the [ISC](LICENSE) license. Map data is licensed by the respective projects
(ODbL for OpenStreetMap and OpenHistoricalMap, its own license for OpenGeofiction).

## Credits

The Push/Pull toolbar icon is adapted from [charm-icons](https://github.com/jaynewey/charm-icons) by jaynewey (MIT License).
