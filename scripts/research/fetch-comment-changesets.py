#!/usr/bin/env python3
"""Cache public OSM changeset diffs and preceding versions for comment replay.
OSM data © OpenStreetMap contributors, ODbL. No credentials or write requests.
Usage: python3 scripts/research/fetch-comment-changesets.py /tmp/osm-comment-review
"""
import concurrent.futures, json, pathlib, re, sys, time, urllib.request
import xml.etree.ElementTree as ET

CACHE = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else '/tmp/osm-comment-review')
CACHE.mkdir(parents=True, exist_ok=True)
ROOT = pathlib.Path(__file__).resolve().parents[2]
IDS = list(dict.fromkeys(re.findall(r'\[Чейнджсет (\d+)\]', (ROOT / 'docs/research/changeset-comment-examples.ru.md').read_text())))
API = 'https://api.openstreetmap.org/api/0.6/'

def get(path, target):
    if target.exists(): return
    for attempt in range(4):
        try:
            request = urllib.request.Request(API + path, headers={'User-Agent':'osm-simple3d-editor/comment-review (read-only research)'})
            with urllib.request.urlopen(request, timeout=60) as response: data = response.read()
            ET.fromstring(data)
            target.write_bytes(data)
            return
        except Exception:
            if attempt == 3: raise
            time.sleep(2 * (attempt+1))

def download(cs):
    get(f'changeset/{cs}/download', CACHE / f'{cs}.osc')
    return cs

if __name__ == '__main__':
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        for cs in pool.map(download, IDS): print('diff', cs, flush=True)
    versions = {kind: set() for kind in ['node','way','relation']}
    for cs in IDS:
        for action in ET.parse(CACHE / f'{cs}.osc').getroot():
            for e in action:
                version = int(e.get('version'))
                if version > 1 and action.tag != 'create': versions[e.tag].add((int(e.get('id')),version-1))
    manifest = []
    # Multi-fetch supports idvVERSION; bounded queries and two readers at most.
    for kind, values in versions.items():
        values = sorted(values)
        for i in range(0,len(values),100):
            batch = values[i:i+100]
            path = f'{kind}s?{kind}s=' + ','.join(f'{id}v{v}' for id,v in batch)
            name = f'previous-{kind}-{i//100}.osm'
            manifest.append({'path':path,'file':name})
    def previous(item):
        get(item['path'], CACHE / item['file'])
        return item['file']
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        for name in pool.map(previous,manifest): print(name,flush=True)
    (CACHE/'manifest.json').write_text(json.dumps({'ids':IDS,'previous':manifest},indent=2)+'\n')
    print('Previous versions', {k:len(v) for k,v in versions.items()},flush=True)
    # Unchanged outlines supply names; use history at the event time, never today's tags.
    contexts = []
    histories = set()
    for cs in IDS:
        changed = {}; timestamp = ''
        for action in ET.parse(CACHE/f'{cs}.osc').getroot():
            for e in action:
                changed[f'{e.tag}/{e.get("id")}'] = e
                timestamp = max(timestamp,e.get('timestamp',''))
        for e in changed.values():
            if not any(t.get('k')=='type' and t.get('v')=='building' for t in e.findall('tag')): continue
            for m in e.findall('member'):
                k=f'{m.get("type")}/{m.get("ref")}'
                if m.get('role')=='outline' and k not in changed:
                    name=k.replace('/','-')+'-history.osm'
                    contexts.append({'changeset':cs,'key':k,'timestamp':timestamp,'file':name})
                    histories.add((k,name))
    def history(item):
        key,name=item
        get(f'{key}/history',CACHE/name)
        return name
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        for name in pool.map(history,sorted(histories)): print(name,flush=True)
    (CACHE/'context-manifest.json').write_text(json.dumps(contexts,indent=2)+'\n')
