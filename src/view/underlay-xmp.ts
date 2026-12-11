/** Portable underlay placement, embedded without recompressing image data. */
import type { Underlay } from './underlays';

const NS = 'https://felispimeja.github.io/osm-simple3d-editor/ns/underlay/1.0/';
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const JPEG_XMP = 'http://ns.adobe.com/xap/1.0/\0';
const PNG_XMP = 'XML:com.adobe.xmp\0\0\0\0\0';
const enc = new TextEncoder(), dec = new TextDecoder();
const bytes = (s: string) => enc.encode(s);
const text = (b: Uint8Array) => dec.decode(b);
const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const p of parts) { out.set(p, offset); offset += p.length; }
  return out;
};
const word = (n: number, little = false) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n, little); return b; };
function crc32(b: Uint8Array) {
  let crc = 0xffffffff;
  for (const v of b) { crc ^= v; for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0); }
  return (crc ^ 0xffffffff) >>> 0;
}
function pngChunk(type: string, data: Uint8Array) {
  const body = concat(bytes(type), data);
  return concat(word(data.length), body, word(crc32(body)));
}

/** Read/replace only the standard XMP container; all other image bytes survive unchanged. */
export function imageXmp(b: Uint8Array, replacement?: string): { xmp?: string; data: Uint8Array } {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const parts: Uint8Array[] = [];
  let xmp: string | undefined;
  if (b[0] === 0xff && b[1] === 0xd8) {
    parts.push(b.slice(0, 2));
    let p = 2;
    while (p < b.length) {
      const start = p;
      if (b[p++] !== 0xff) throw Error('Invalid JPEG');
      while (b[p] === 0xff) p++;
      const marker = b[p++];
      if (marker === 0xda || marker === 0xd9) { parts.push(b.slice(start)); break; }
      if (p + 2 > b.length) throw Error('Invalid JPEG');
      const size = view.getUint16(p);
      if (size < 2 || p + size > b.length) throw Error('Invalid JPEG');
      const payload = b.subarray(p + 2, p + size);
      if (marker === 0xe1 && text(payload.subarray(0, JPEG_XMP.length)) === JPEG_XMP) {
        if (xmp !== undefined) throw Error('Multiple XMP packets');
        xmp = text(payload.subarray(JPEG_XMP.length));
        if (replacement === undefined) parts.push(b.slice(start, p + size));
      } else parts.push(b.slice(start, p + size));
      p += size;
    }
    if (replacement !== undefined) {
      const payload = bytes(JPEG_XMP + replacement);
      if (payload.length > 65533) throw Error('XMP too large for JPEG');
      const size = payload.length + 2;
      parts.splice(parts[1]?.[1] === 0xe0 ? 2 : 1, 0, concat(new Uint8Array([255, 225, size >> 8, size & 255]), payload));
    }
  } else if (text(b.subarray(1, 4)) === 'PNG' && b[0] === 137) {
    parts.push(b.slice(0, 8));
    let end = false;
    for (let p = 8; p < b.length;) {
      if (p + 12 > b.length) throw Error('Invalid PNG');
      const n = view.getUint32(p), next = p + n + 12;
      if (next > b.length) throw Error('Invalid PNG');
      const type = text(b.subarray(p + 4, p + 8));
      const payload = b.subarray(p + 8, p + 8 + n);
      if (type === 'iTXt' && text(payload.subarray(0, 'XML:com.adobe.xmp\0'.length)) === 'XML:com.adobe.xmp\0') {
        if (text(payload.subarray(0, PNG_XMP.length)) !== PNG_XMP) throw Error('Unsupported XMP iTXt encoding');
        if (xmp !== undefined) throw Error('Multiple XMP packets');
        xmp = text(payload.subarray(PNG_XMP.length));
        if (replacement === undefined) parts.push(b.slice(p, next));
      } else {
        if (type === 'IEND' && replacement !== undefined) parts.push(pngChunk('iTXt', bytes(PNG_XMP + replacement)));
        parts.push(b.slice(p, next));
      }
      p = next;
      if (type === 'IEND') { end = true; break; }
    }
    if (!end) throw Error('Invalid PNG');
  } else if (text(b.subarray(0, 4)) === 'RIFF' && text(b.subarray(8, 12)) === 'WEBP') {
    if (view.getUint32(4, true) + 8 !== b.length) throw Error('Invalid WebP');
    const chunks: Uint8Array[] = [];
    let extended = false, dimensions: [number, number] | undefined, alpha = false;
    for (let p = 12; p < b.length;) {
      if (p + 8 > b.length) throw Error('Invalid WebP');
      const n = view.getUint32(p + 4, true), next = p + 8 + n + (n & 1);
      if (next > b.length) throw Error('Invalid WebP');
      const type = text(b.subarray(p, p + 4)), chunk = b.slice(p, next), d = b.subarray(p + 8, p + 8 + n);
      if (type === 'XMP ') {
        if (xmp !== undefined) throw Error('Multiple XMP packets');
        xmp = text(d);
        if (replacement === undefined) chunks.push(chunk);
      } else {
        if (type === 'VP8X') { if (n !== 10) throw Error('Invalid VP8X'); extended = true; if (replacement !== undefined) chunk[8] |= 4; }
        if (type === 'VP8 ' && n >= 10) dimensions = [(d[6] | d[7] << 8) & 0x3fff, (d[8] | d[9] << 8) & 0x3fff];
        if (type === 'VP8L' && n >= 5) { dimensions = [1 + (d[1] | (d[2] & 63) << 8), 1 + ((d[2] >> 6) | d[3] << 2 | (d[4] & 15) << 10)]; alpha = !!(d[4] & 16); }
        chunks.push(chunk);
      }
      p = next;
    }
    if (replacement !== undefined) {
      if (!extended) {
        if (!dimensions || !dimensions[0] || !dimensions[1]) throw Error('Invalid WebP dimensions');
        const d = new Uint8Array(10); d[0] = 4 | (alpha ? 16 : 0);
        for (let i = 0; i < 3; i++) { d[4 + i] = (dimensions[0] - 1) >> (8 * i); d[7 + i] = (dimensions[1] - 1) >> (8 * i); }
        chunks.unshift(concat(bytes('VP8X'), word(10, true), d));
      }
      const d = bytes(replacement);
      chunks.push(concat(bytes('XMP '), word(d.length, true), d, new Uint8Array(d.length & 1)));
    }
    const body = concat(bytes('WEBP'), ...chunks);
    return { xmp, data: concat(bytes('RIFF'), word(body.length, true), body) };
  } else throw Error('Unsupported image format');
  return { xmp, data: concat(...parts) };
}

export type Placement = Pick<Underlay, 'name' | 'width' | 'height' | 'center' | 'scale' | 'rotation' | 'tilt' | 'spin' | 'elevation' | 'level' | 'building' | 'mirror' | 'opacity' | 'visible' | 'locked'>;
export interface UnderlayMetadata { version: 1; crs: 'EPSG:4326'; server: string; placement: Placement }
export function validateMetadata(value: unknown): UnderlayMetadata {
  const m = value as UnderlayMetadata, p = m?.placement;
  const finite = (n: unknown) => typeof n === 'number' && Number.isFinite(n);
  if (m?.version !== 1 || m.crs !== 'EPSG:4326' || typeof m.server !== 'string' || !p
    || typeof p.name !== 'string' || p.name.length > 4096
    || !Array.isArray(p.center) || p.center.length !== 2 || !p.center.every(finite)
    || Math.abs(p.center[0]) > 180 || Math.abs(p.center[1]) > 90
    || ![p.width, p.height].every((n) => Number.isInteger(n) && n > 0)
    || !finite(p.scale) || p.scale <= 0 || ![p.rotation, p.tilt, p.elevation, p.opacity].every(finite)
    || p.opacity < 0 || p.opacity > 1 || ![p.spin, p.level].every((n) => n === undefined || finite(n))
    || ![p.visible, p.mirror].every((n) => typeof n === 'boolean')
    || (p.locked !== undefined && typeof p.locked !== 'boolean')
    || (p.building !== undefined && (typeof p.building !== 'string' || p.building.length > 512))
    || (p.level !== undefined && p.building === undefined)) throw Error('Invalid underlay metadata');
  // Whitelist fields: imported JSON must not replace blob, id or local bookkeeping.
  const { name, width, height, center, scale, rotation, tilt, spin, elevation, level, building, mirror, opacity, visible, locked } = p;
  return { version: 1, crs: 'EPSG:4326', server: m.server, placement: { name, width, height, center, scale, rotation, tilt, spin, elevation, level, building, mirror, opacity, visible, locked } };
}
function xml(source: string) {
  // Some camera/exporter JPEGs terminate their XMP packet with NUL bytes.
  // These are container padding, not XML; keep interior NULs invalid.
  const doc = new DOMParser().parseFromString(source.replace(/\0+$/, ''), 'application/xml');
  if (doc.querySelector('parsererror') || doc.doctype) throw Error('Invalid XMP');
  return doc;
}
export async function readUnderlayMetadata(blob: Blob): Promise<UnderlayMetadata | undefined> {
  const b = new Uint8Array(await blob.arrayBuffer());
  const source = blob.type === 'image/svg+xml' ? text(b) : imageXmp(b).xmp;
  if (!source || !source.includes(NS)) return;
  const doc = xml(source), nodes = doc.getElementsByTagNameNS(NS, 'placement');
  if (!nodes.length) return;
  if (nodes.length !== 1) throw Error('Multiple underlay placements');
  return validateMetadata(JSON.parse(nodes[0].textContent || ''));
}
export async function exportUnderlay(u: Underlay, server: string): Promise<Blob> {
  const placement = validateMetadata({ version: 1, crs: 'EPSG:4326', server, placement: u });
  const b = new Uint8Array(await u.blob.arrayBuffer()), svg = u.blob.type === 'image/svg+xml';
  const source = svg ? text(b) : imageXmp(b).xmp;
  const doc = xml(source || `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="${RDF}"/></x:xmpmeta>`);
  for (const node of Array.from(doc.getElementsByTagNameNS(NS, 'placement'))) node.remove();
  let rdf = doc.getElementsByTagNameNS(RDF, 'RDF')[0];
  if (!rdf) {
    if (!svg) throw Error('Missing XMP RDF');
    const metadata = doc.createElementNS('http://www.w3.org/2000/svg', 'metadata');
    rdf = doc.createElementNS(RDF, 'rdf:RDF'); metadata.append(rdf); doc.documentElement.append(metadata);
  }
  const desc = doc.createElementNS(RDF, 'rdf:Description'); desc.setAttributeNS(RDF, 'rdf:about', '');
  const property = doc.createElementNS(NS, 's3d:placement'); property.textContent = JSON.stringify(placement);
  desc.append(property); rdf.append(desc);
  const serialized = new XMLSerializer().serializeToString(doc);
  return new Blob([svg ? bytes(serialized) : imageXmp(b, serialized).data as Uint8Array<ArrayBuffer>], { type: u.blob.type });
}
