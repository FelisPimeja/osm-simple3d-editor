/** Replay the committed generator against actual OSM version differences; no network. */
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
const root = new URL('../../', import.meta.url);
const inputs=JSON.parse(gunzipSync(await readFile(new URL('docs/research/changeset-comment-replay.inputs.json.gz',root))));
globalThis.localStorage={getItem:()=> 'en'};
const vite=await createServer({root:fileURLToPath(root),configFile:false,server:{middlewareMode:true,ws:false,watch:null},appType:'custom'});
try {
 const {suggestComment,commentBuildingName}=await vite.ssrLoadModule('/src/edit/changeset-comment.ts');
 const results=inputs.cases.map(c=>{
  const variants={};
  for(const language of ['ru','en'])for(const floorNumbering of ['first','ground']) {
   const result=suggestComment(c.changes,{language,floorNumbering,groupOf:key=>c.parents[key],isGroup:key=>c.groups.includes(key),buildingName:key=>commentBuildingName(c.names[key]??{},undefined,language),fixedTags:()=>[]});
   if(!result.trim() || result.length>250)throw Error(`${c.id} ${language}/${floorNumbering}: ${result.length}`);
   variants[`${language}/${floorNumbering}`]=result;
  }
  return {number:c.number,id:c.id,title:c.title,original:c.original,proposed:c.proposed,variants,rawCounts:c.rawCounts,tagChangeCount:c.changes.length,supportingObjects:c.supportingObjects,movedNodeCount:c.movedNodeCount,knownGroups:c.groups.length,historicalOutlines:c.historicalOutlines};
 });
 await writeFile(new URL('docs/research/changeset-comment-replay.results.json',root),JSON.stringify({generatorRevision:execFileSync('git',['rev-parse','--short','HEAD'],{cwd:fileURLToPath(root),encoding:'utf8'}).trim(),baselineRevision:inputs.generatorRevision,generatorModified:!!execFileSync('git',['status','--porcelain','--','src/edit/changeset-comment.ts','src/i18n/index.ts','src/i18n/locales/en.json'],{cwd:fileURLToPath(root),encoding:'utf8'}).trim(),generatorSha256:createHash('sha256').update(await readFile(new URL('src/edit/changeset-comment.ts',root))).digest('hex'),variants:'ru/en × first/ground; no autofix provenance; explicit building relations in diff only',results},null,2)+'\n');
 for(const c of results)console.log(`${c.number}. ${c.id} (${c.tagChangeCount} objects, ${c.knownGroups} building relations)\n${c.variants['ru/first']}\n`);
}finally{await vite.close();delete globalThis.localStorage;}
