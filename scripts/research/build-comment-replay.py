#!/usr/bin/env python3
"""Convert cached public OSM versions into auditable TagChange inputs. See replay report for coverage."""
import collections, gzip, hashlib, json, pathlib, re, sys
import xml.etree.ElementTree as ET
ROOT = pathlib.Path(__file__).resolve().parents[2]
CACHE = pathlib.Path(sys.argv[1] if len(sys.argv)>1 else '/tmp/osm-comment-review')
OUT = ROOT / 'docs/research/changeset-comment-replay.inputs.json.gz'
manifest = json.loads((CACHE/'manifest.json').read_text())
previous = {}
for item in manifest['previous']:
    for e in ET.parse(CACHE/item['file']).getroot(): previous[(e.tag,e.get('id'),int(e.get('version')))] = e

def tags(e): return {t.get('k'):t.get('v') for t in e.findall('tag')} if e is not None else {}
def refs(e): return [int(n.get('ref')) for n in e.findall('nd')] if e is not None else []
def members(e): return [dict(type=m.get('type'),ref=int(m.get('ref')),role=m.get('role','')) for m in e.findall('member')] if e is not None else []
def key(e): return f'{e.tag}/{e.get("id")}'
def coord(e): return [float(e.get('lon')),float(e.get('lat'))] if e is not None and e.get('lon') else None
sections = re.split(r'^## (\d+)\. ', (ROOT/'docs/research/changeset-comment-examples.ru.md').read_text(),flags=re.M)
cases=[]
for i in range(1,len(sections),2):
    n,section=sections[i:i+2]
    cs=int(re.search(r'\[Чейнджсет (\d+)\]',section)[1])
    original,proposed = [re.search(r'\*\*'+heading+r' комментарий\*\*\s*\n\n((?:>[^\n]*\n?)+)',section)[1] for heading in ['Текущий','Предлагаемый']]
    quote=lambda s:'\n'.join(line.removeprefix('> ') for line in s.rstrip().splitlines())
    records=collections.defaultdict(list);counts=collections.Counter()
    for action in ET.parse(CACHE/f'{cs}.osc').getroot():
        for e in action: records[key(e)].append((action.tag,e));counts[action.tag]+=1
    baseline={};after={};actions={}
    for k,items in records.items():
        items.sort(key=lambda x:int(x[1].get('version')))
        first,last=items[0],items[-1]
        if first[0]=='create' and last[0]=='delete': continue
        baseline[k] = None if first[0]=='create' else previous[(first[1].tag,first[1].get('id'),int(first[1].get('version'))-1)]
        after[k] = None if last[0]=='delete' else last[1]
        actions[k]='create' if first[0]=='create' else last[0]
    moves={}
    for k,b in baseline.items():
        if k.startswith('node/') and b is not None and after[k] is not None and coord(b)!=coord(after[k]):
            moves[int(k.split('/')[1])]={'id':int(k.split('/')[1]),'from':coord(b),'to':coord(after[k])}
    parents={};names={};groups=set()
    for k,b in baseline.items():
        a=after[k];t=tags(a) or tags(b)
        names[k]={kk:vv for kk,vv in t.items() if kk=='name' or kk.startswith('name:')}
        if t.get('type')=='building':
            groups.add(k)
            # Current parents take precedence, previous parents retain removed/deleted parts.
            for m in members(b)+members(a): parents[f'{m["type"]}/{m["ref"]}']=k
    outlines = []
    for item in json.loads((CACHE/'context-manifest.json').read_text()):
        if str(item['changeset']) != str(cs): continue
        history = [e for e in ET.parse(CACHE/item['file']).getroot() if e.get('timestamp','') <= item['timestamp']]
        if not history: raise ValueError(f'No historical outline: {item}')
        e = max(history,key=lambda x:int(x.get('version')))
        if e.get('visible')=='false': continue
        names[item['key']]={kk:vv for kk,vv in tags(e).items() if kk=='name' or kk.startswith('name:')}
        outlines.append({'key':item['key'],'version':int(e.get('version')),'at':item['timestamp']})
    for k in groups:
        t=names[k]
        if not t:
            for m in members(after[k]) or members(baseline[k]):
                if m['role']=='outline': names[k]=names.get(f'{m["type"]}/{m["ref"]}',{});break
    def moved_nodes(k,seen=None):
        seen=set() if seen is None else seen
        if k in seen:return set()
        seen.add(k)
        e=after.get(k);b=baseline.get(k)
        if k.startswith('node/'):return {int(k[5:])}&moves.keys()
        if k.startswith('way/'):return (set(refs(e))&set(refs(b)))&moves.keys()
        result=set()
        if (tags(e) or tags(b)).get('type')=='multipolygon':
            for m in members(e):result|=moved_nodes(f'{m["type"]}/{m["ref"]}',seen)
        return result
    changes=[]
    for k,b in baseline.items():
        a=after[k];before=tags(b);now=tags(a);c={'key':k,'feature':{'key':k,'version':int((a if a is not None else b).get('version')),'tags':now if a is not None else before},'before':before,'after':now,'created':actions[k]=='create','diff':[dict(tag=t,**({'from':before[t]} if t in before else {}),**({'to':now[t]} if t in now else {})) for t in sorted(before.keys()|now.keys()) if before.get(t)!=now.get(t)]}
        if a is None:c['deleted']=True
        if k.startswith('relation/'):
            c['feature']['relMembers']=members(a if a is not None else b)
            if members(b)!=members(a): c.update(members=members(a),membersBefore=members(b))
        if k.startswith('way/') and refs(b)!=refs(a):c['wayNodes']={'before':refs(b),'after':refs(a)}
        mm=moved_nodes(k)
        if mm:c['nodeMoves']=[moves[id] for id in sorted(mm)]
        if c['created'] or c.get('deleted') or c['diff'] or c.get('members') is not None or c.get('wayNodes') or mm:changes.append(c)
    supporting=sum(not c['before'] and not c['after'] for c in changes)
    cases.append({'number':int(n),'id':cs,'title':section.splitlines()[0],'original':quote(original),'proposed':quote(proposed),'rawCounts':dict(counts),'supportingObjects':supporting,'changes':changes,'parents':parents,'groups':sorted(groups),'names':names,'movedNodeCount':len(moves),'historicalOutlines':outlines})
payload={'attribution':'© OpenStreetMap contributors, ODbL 1.0; https://www.openstreetmap.org/copyright','source':'https://api.openstreetmap.org/api/0.6/changeset/{id}/download; prior versions fetched via multi-fetch; unchanged outlines selected from history at the event timestamp','generatorRevision':'29e6491','sourceHashes':{p.name:hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted(CACHE.glob('*.os*'))},'cases':cases}
OUT.write_bytes(gzip.compress((json.dumps(payload,ensure_ascii=False,separators=(',',':'))+'\n').encode(),mtime=0))

print(OUT,OUT.stat().st_size,'bytes',len(cases),'cases')
