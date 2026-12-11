/**
 * Build the game, strategy lab and finance analysis into one self-contained HTML backup.
 * Usage: node --expose-internals build-offline.mjs SOURCE_PROJECT OUTPUT.html
 * Requires Node's bundled Acorn (tested with Node v24.22.3). No packages/network.
 * Writes only OUTPUT.html and OUTPUT.html.manifest.json, both outside SOURCE_PROJECT.
 * Rejects changed module forms/resources rather than guessing transformations.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const argv=process.argv.slice(2);
if(argv.length!==2)throw new Error('Usage: node --expose-internals build-offline.mjs SOURCE_PROJECT OUTPUT.html');
const source=fs.realpathSync(argv[0]);
assert.ok(fs.statSync(source).isDirectory(),'Source must be a project directory.');
const requestedOutput=path.resolve(argv[1]);
assert.equal(path.extname(requestedOutput).toLowerCase(),'.html','Output must be .html.');
const manifestPath=requestedOutput+'.manifest.json';
const within=(base,target)=>{const rel=path.relative(base,target);return rel===''||(!rel.startsWith('..'+path.sep)&&rel!=='..'&&!path.isAbsolute(rel));};
function resolveFuturePath(p){if(fs.existsSync(p))return fs.realpathSync(p);const parent=path.dirname(p);if(parent===p)return p;return path.join(resolveFuturePath(parent),path.basename(p));}
for(const p of [requestedOutput,manifestPath])assert.ok(!within(source,resolveFuturePath(p)),'Refusing output inside source tree.');
const pages = [
  { file: 'index.html', entry: 'app.mjs', key: 'game', bodyClass: '' },
  { file: 'lab.html', entry: 'lab-ui.mjs', key: 'lab', bodyClass: 'lab-page' },
  { file: 'analysis.html', entry: 'analysis-ui.mjs', key: 'analysis', bodyClass: 'analysis-page' },
];
const bytes={},texts={},snapshots={};
const sha=buf=>createHash('sha256').update(buf).digest('hex');
function readSource(name) {
 assert.match(name,/^[a-z0-9-]+\.(?:mjs|html|css|svg)$/u,'Only local flat dist resources supported.');
 if (texts[name]!==undefined) return texts[name];
 const f=path.join(source,'dist',name);assert.ok(fs.existsSync(f),`Required source is missing: dist/${name}`);
 assert.ok(!fs.lstatSync(f).isSymbolicLink(),`Source symlinks unsupported: ${name}`);assert.ok(within(source,fs.realpathSync(f)));
 bytes[name]=fs.readFileSync(f);texts[name]=bytes[name].toString('utf8');
 assert.ok(Buffer.from(texts[name],'utf8').equals(bytes[name]),`Source must be UTF-8: ${name}`);
 snapshots[name]={path:'dist/'+name,bytes:bytes[name].length,sha256:sha(bytes[name])};
 for(const dest of [requestedOutput,manifestPath])if(fs.existsSync(dest)){const a=fs.statSync(f),b=fs.statSync(dest);assert.ok(a.dev!==b.dev||a.ino!==b.ino,'Refusing destination hard-linked to a source file.');}
 return texts[name];
}
for(const page of pages)readSource(page.file);
readSource('favicon.svg');
const require=createRequire(import.meta.url);
let acorn;try{acorn=require('internal/deps/acorn/acorn/dist/acorn');}catch{throw new Error('Node bundled Acorn unavailable. Run this builder with node --expose-internals.');}
const parserLocator='internal/deps/acorn/acorn/dist/acorn';
const parserSource=process.binding('natives')[parserLocator];
assert.equal(typeof parserSource,'string','Parser provenance is unavailable.');
const namespace={};
const moduleNames=[];
const parsed=new Map();
function walk(node,visit){if(!node||typeof node!=='object')return;visit(node);for(const value of Object.values(node)){if(Array.isArray(value))value.forEach(x=>walk(x,visit));else if(value&&typeof value==='object')walk(value,visit);}}
function parseModule(name){if(parsed.has(name))return;const code=readSource(name);namespace[name]='__offline_'+name.slice(0,-4).replaceAll('-','_');const ast=acorn.parse(code,{ecmaVersion:'latest',sourceType:'module'});const imports=[],exports=[],edits=[];let seenBody=false;
 walk(ast,node=>{assert.ok(node.type!=='ImportExpression',`Dynamic import unsupported in ${name}`);assert.ok(!(node.type==='MetaProperty'&&node.meta.name==='import'),`import.meta unsupported in ${name}`);});
 for(const node of ast.body){
  if(node.type==='ImportDeclaration'){
   assert.ok(!seenBody,`Imports must precede executable source: ${name}`);assert.ok(!node.attributes||node.attributes.length===0,'Import attributes unsupported.');
   const target=node.source.value;assert.equal(typeof target,'string');assert.match(target,/^\.\/[a-z0-9-]+\.mjs$/u);const provider=target.slice(2);assert.ok(fs.existsSync(path.join(source,'dist',provider)),`Unknown import provider ${target}`);namespace[provider]='__offline_'+provider.slice(0,-4).replaceAll('-','_');assert.ok(node.specifiers.length>0,'Bare imports unsupported.');
   const specifiers=node.specifiers.map(s=>{assert.equal(s.type,'ImportSpecifier','Only named static imports supported.');assert.equal(s.imported.type,'Identifier');assert.equal(s.local.type,'Identifier');return {imported:s.imported.name,local:s.local.name};});
   imports.push({provider,specifiers});edits.push({start:node.start,end:node.end,replacement:`const {${specifiers.map(s=>s.imported===s.local?s.local:s.imported+':'+s.local).join(',')}} = ${namespace[provider]};`});
  }else if(node.type==='ExportNamedDeclaration'){
   seenBody=true;assert.ok(node.declaration&&!node.source&&node.specifiers.length===0,`Only direct named declarations supported in ${name}`);const declaration=node.declaration;
   if(declaration.type==='FunctionDeclaration'){assert.ok(declaration.id?.type==='Identifier');exports.push(declaration.id.name);}
   else{assert.equal(declaration.type,'VariableDeclaration','Only functions and const exports supported.');assert.equal(declaration.kind,'const','Mutable exports require live bindings and are unsupported.');for(const d of declaration.declarations){assert.equal(d.id.type,'Identifier','Destructured export unsupported.');exports.push(d.id.name);}}
   edits.push({start:node.start,end:declaration.start,replacement:''});
  }else{seenBody=true;assert.ok(!node.type.startsWith('Export'),`Unsupported export form in ${name}`);}
 }
 assert.equal(new Set(exports).size,exports.length,'Duplicate exports.');
 const providers=imports.map(x=>x.provider);assert.equal(new Set(providers).size,providers.length,'Repeated module import is unsupported.');
 if(pages.some(page=>page.entry===name))assert.equal(exports.length,0,'Entrypoint exports are unsupported.');
 parsed.set(name,{ast,imports,exports,edits});
}
// Derive the complete live dependency graph from the three HTML entrypoints.
const visiting=new Set(),visited=new Set();
function visitModule(name){
 if(visited.has(name))return;
 assert.ok(!visiting.has(name),`Module dependency cycle: ${name}`);visiting.add(name);parseModule(name);
 for(const edge of parsed.get(name).imports)visitModule(edge.provider);
 visiting.delete(name);visited.add(name);moduleNames.push(name);
}
for(const page of pages)visitModule(page.entry);
assert.equal(new Set(Object.values(namespace)).size,moduleNames.length,'Module namespace collision.');
for(const [name,m]of parsed)for(const imp of m.imports){const provider=parsed.get(imp.provider);for(const specifier of imp.specifiers)assert.ok(provider.exports.includes(specifier.imported),`Unresolved import ${name}: ${specifier.imported}`);assert.ok(moduleNames.indexOf(imp.provider)<moduleNames.indexOf(name),'Dependency must initialize before consumer.');}
function transform(name){const m=parsed.get(name);let code=texts[name];for(const edit of [...m.edits].sort((a,b)=>b.start-a.start))code=code.slice(0,edit.start)+edit.replacement+code.slice(edit.end);return `const ${namespace[name]} = (()=>{\n'use strict';\n${code}\nreturn {${m.exports.join(',')}};\n})();\n`;}

// Bounded static HTML parsing. Script/style payloads are removed before tag checks.
function attrs(tag){const prefix=/^<\/?[a-zA-Z][\w:-]*/u.exec(tag);assert.ok(prefix,'Invalid HTML tag.');const rest=tag.slice(prefix[0].length).replace(/\/?\s*>$/u,'');let pos=0;const result=new Map();while(pos<rest.length){const ws=/^\s+/u.exec(rest.slice(pos));if(ws)pos+=ws[0].length;if(pos===rest.length)break;const a=/^([^\s=<>\/'"]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'`=<>]+)))?/u.exec(rest.slice(pos));assert.ok(a,`Unsupported HTML attributes: ${tag}`);const key=a[1].toLowerCase();assert.ok(!result.has(key),`Duplicate attribute ${key}`);result.set(key,a[2]??a[3]??a[4]??null);pos+=a[0].length;}return result;}
const tagPattern=/<\/?[a-zA-Z][\w:-]*(?:(?:[^<>"']|"[^"]*"|'[^']*')*)>/gu;
function sourcePage(name,entry){let html=texts[name];const scriptTags=[...html.matchAll(/<script\b[^>]*>[\s\S]*?<\/script\s*>/giu)];assert.equal(scriptTags.length,1,`${name} must have one module entry script.`);const full=scriptTags[0][0];const open=full.match(/^<script\b[^>]*>/iu)[0];const a=attrs(open);assert.equal(a.get('type'),'module');assert.equal(a.get('src'),entry);assert.equal(full.slice(open.length).replace(/<\/script\s*>$/iu,'').trim(),'','Inline scripts unsupported.');html=html.slice(0,scriptTags[0].index)+html.slice(scriptTags[0].index+full.length);
 const heads=[...html.matchAll(/<head\b[^>]*>([\s\S]*?)<\/head\s*>/giu)],bodies=[...html.matchAll(/<body\b([^>]*)>([\s\S]*?)<\/body\s*>/giu)];assert.equal(heads.length,1);assert.equal(bodies.length,1);assert.ok(!/<style\b/iu.test(html),'Source inline styles require review.');
 const page=pages.find(p=>p.file===name);const bodyAttributes=attrs('<body'+bodies[0][1]+'>');
 if(page.bodyClass){assert.equal(bodyAttributes.get('class'),page.bodyClass);assert.equal(bodyAttributes.size,1,'Unexpected page body attributes.');}else assert.equal(bodyAttributes.size,0,'Unexpected game body attributes.');
 const stylesheetLinks=[];let faviconCount=0;
 let head=heads[0][1].replace(/<link\b[^>]*>/giu,tag=>{const a=attrs(tag);if(a.get('rel')==='stylesheet'){assert.match(a.get('href'),/^[a-z0-9-]+\.css$/u,'Unknown stylesheet.');stylesheetLinks.push(a.get('href'));readSource(a.get('href'));return '';}if(a.get('rel')==='icon'){assert.equal(a.get('href'),'favicon.svg');faviconCount++;return '';}throw new Error('Unexpected head resource link.');});
 assert.equal(faviconCount,1,`${name}: expected one favicon.`);assert.equal(new Set(stylesheetLinks).size,stylesheetLinks.length,'Repeated CSS dependency.');
 const title=/<title>([\s\S]*?)<\/title>/iu.exec(head);assert.ok(title);return {head,body:bodies[0][2],title:title[1],styles:stylesheetLinks};}
for(const page of pages)Object.assign(page,sourcePage(page.file,page.entry));
const game=pages[0],lab=pages[1],analysis=pages[2];
// Preserve every page's stylesheet precedence; reject incompatible cascades.
const cssFiles=[],cssEdges=new Map();
for(const page of pages){for(const name of page.styles)if(!cssEdges.has(name))cssEdges.set(name,new Set());for(let i=1;i<page.styles.length;i++)cssEdges.get(page.styles[i]).add(page.styles[i-1]);}
const cssVisiting=new Set();
function visitCss(name){if(cssFiles.includes(name))return;assert.ok(!cssVisiting.has(name),'Conflicting page stylesheet order.');cssVisiting.add(name);for(const dependency of cssEdges.get(name))visitCss(dependency);cssVisiting.delete(name);cssFiles.push(name);}
for(const name of cssEdges.keys())visitCss(name);
const routeEdits=[];
function rewriteLinks(markup,page){return markup.replace(/<a\b[^>]*>/giu,tag=>{const a=attrs(tag);const href=a.get('href');if(!href)return tag;const target=/^(?:\.\/)?(index|lab|analysis)\.html(?:#([A-Za-z][\w-]*))?$/u.exec(href);if(!target)return tag;const anchor=target[2]?`#${target[2]}`:(target[1]==='index'?'#game':'#'+target[1]);const replaced=tag.replace(/\bhref\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/iu,`href="${anchor}"`).replace(/\s+target\s*=\s*(?:"_blank"|'_blank'|_blank)(?=\s|>)/giu,'');routeEdits.push({page,from:href,to:anchor,blankTargetRemoved:a.get('target')==='_blank'});return replaced;});}
for(const page of pages)page.rewrittenBody=rewriteLinks(page.body,page.file);
for(const key of ['game','lab','analysis'])assert.ok(routeEdits.some(x=>x.to==='#'+key),`Missing navigation link to ${key}.`);
for(const name of cssFiles){assert.ok(!/<\/style/iu.test(texts[name]),'CSS closing tag is unsupported.');assert.ok(!/@import\b/iu.test(texts[name]),'CSS imports unsupported.');for(const m of texts[name].matchAll(/url\(\s*["']?([^"')\s]+)/giu))assert.ok(m[1].startsWith('data:'),'CSS external resource unsupported.');}
const body=pages.map(page=>`<div id="offline-${page.key}-view"${page.bodyClass?' class="'+page.bodyClass+'"':''}${page.key==='game'?'':' hidden'}>${page.rewrittenBody}</div>`).join('\n');
const ids=[];const resources=[];for(const m of body.matchAll(tagPattern)){const tag=m[0];if(tag.startsWith('</'))continue;const a=attrs(tag);if(a.has('id'))ids.push(a.get('id'));for(const key of ['src','srcset','poster'])if(a.has(key)){resources.push({tag:tag.slice(0,40),key,value:a.get(key)});assert.ok(a.get(key)?.startsWith('data:'),'Automatic external resource remains in body.');}if(/^<(?:iframe|object|embed|base)\b/iu.test(tag))throw new Error('Unexpected embedded resource.');if(/^<link\b/iu.test(tag))throw new Error('Unexpected body link resource.');}
assert.equal(new Set(ids).size,ids.length,'Duplicate static DOM IDs.');
const anchorRoutes={};
for(const page of pages)for(const m of page.rewrittenBody.matchAll(tagPattern)){if(m[0].startsWith('</'))continue;const id=attrs(m[0]).get('id');if(id!==undefined)anchorRoutes[id]=page.key;}
const router=`(()=>{
'use strict';
const views={game:document.getElementById('offline-game-view'),lab:document.getElementById('offline-lab-view'),analysis:document.getElementById('offline-analysis-view')};
const titles=${JSON.stringify(Object.fromEntries(pages.map(page=>[page.key,page.title])))};
const anchorRoutes=${JSON.stringify(anchorRoutes)};
function route(){
 const hash=window.location.hash;
 const key=hash==='#lab'?'lab':hash==='#analysis'?'analysis':Object.hasOwn(anchorRoutes,hash.slice(1))?anchorRoutes[hash.slice(1)]:'game';
 if(key!=='game'){
  const pause=document.getElementById('pause-button');
  if(pause&&!pause.disabled&&pause.textContent.trim()==='暫停')pause.click();
 }
 if(key!=='lab'){
  const cancel=document.getElementById('lab-cancel');
  if(cancel&&!cancel.disabled)cancel.click();
 }
 for(const [name,view] of Object.entries(views))view.hidden=name!==key;
 document.title=titles[key];
 requestAnimationFrame(()=>{
  window.dispatchEvent(new Event('resize'));
  if(['#game','#lab','#analysis',''].includes(hash))window.scrollTo({top:0,behavior:'instant'});
  else{const target=document.getElementById(hash.slice(1));if(target&&views[key].contains(target))target.scrollIntoView({block:'start',behavior:'instant'});}
 });
}
window.addEventListener('hashchange',route);route();
})();`;
let script=`(()=>{\n'use strict';\n${moduleNames.map(transform).join('\n')}\n${router}\n})();\n`;
const syntax=spawnSync(process.execPath,['--check','-'],{input:script,encoding:'utf8'});assert.equal(syntax.status,0,syntax.stderr||'Generated JS syntax failed.');acorn.parse(script,{ecmaVersion:'latest',sourceType:'script'});
script=script.replace(/<\/script/giu,'<\\/script');
const favicon='data:image/svg+xml;base64,'+bytes['favicon.svg'].toString('base64');
const css=cssFiles.map(name=>'/* OFFLINE CSS: '+name+' */\n'+texts[name]).join('\n')+'\n#offline-game-view[hidden],#offline-lab-view[hidden],#offline-analysis-view[hidden]{display:none!important}\n';
const html=`<!doctype html>\n<html lang="zh-Hant">\n<head>${game.head}\n<link rel="icon" type="image/svg+xml" href="${favicon}">\n<style>\n${css}\n</style>\n</head>\n<body>\n${body}\n<script>\n${script}\n</script>\n</body>\n</html>\n`;
assert.equal([...html.matchAll(/<script\b/giu)].length,1,'Unexpected script tag in output.');assert.equal([...html.matchAll(/<\/script\s*>/giu)].length,1,'Unexpected script closing tag.');
const names=Object.keys(snapshots);
// Detect any concurrent source change before writing a result bound to these bytes.
for(const name of names)assert.ok(fs.readFileSync(path.join(source,'dist',name)).equals(bytes[name]),`Source changed while bundling: ${name}`);
const manifest={schemaVersion:2,sourceProject:source,output:requestedOutput,nodeVersion:process.version,
 builderSha256:sha(fs.readFileSync(fileURLToPath(import.meta.url))),parser:{locator:parserLocator,version:acorn.version,sha256:sha(parserSource)},
 sourceFiles:names.map(name=>snapshots[name]),modules:moduleNames.map(name=>({file:name,namespace:namespace[name],imports:parsed.get(name).imports,exports:parsed.get(name).exports})),moduleOrder:moduleNames,
 entrypoints:pages.map(page=>({page:page.file,module:page.entry,route:'#'+page.key,wrapperId:'offline-'+page.key+'-view',bodyClass:page.bodyClass})),
 engineInstanceCount:moduleNames.filter(name=>name==='engine.mjs').length,
 routing:{anchorRoutes,routes:['#game','#lab','#lab-*','#analysis','#analysis-*','#workbench','#history-section','#about'],pauseGameOnLeave:'normal pause button click only if enabled and label is 暫停',cancelLabOnLeave:'normal lab-cancel click only if enabled',rewrittenLinks:routeEdits},
 staticDomIds:ids,duplicateIds:[],automaticExternalBodyResources:resources,cssFiles,sourcePageDependencies:Object.fromEntries(pages.map(page=>[page.key,page.styles])),
 syntaxCheckExitCode:syntax.status,outputBytes:Buffer.byteLength(html),outputSha256:sha(html),fileOriginVerification:'NOT_VERIFIED: browser environment disallows file://; HTTP preview is separate.'};
fs.mkdirSync(path.dirname(requestedOutput),{recursive:true});fs.writeFileSync(requestedOutput,html);fs.writeFileSync(manifestPath,JSON.stringify(manifest,null,2));assert.equal(sha(fs.readFileSync(requestedOutput)),manifest.outputSha256);assert.equal(JSON.parse(fs.readFileSync(manifestPath)).outputSha256,manifest.outputSha256);
console.log(JSON.stringify({output:requestedOutput,manifest:manifestPath,bytes:manifest.outputBytes,sha256:manifest.outputSha256,sourceFiles:names.length,modules:moduleNames.length,staticIds:ids.length,syntaxExitCode:syntax.status}));
