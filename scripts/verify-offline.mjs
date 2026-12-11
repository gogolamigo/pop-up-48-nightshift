/** Read-only AST correspondence check and embedded-core runtime replay.
 * node --expose-internals verify-offline.mjs SOURCE_PROJECT OUTPUT.html
 * Prints JSON. No source or output mutations.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {spawnSync} from 'node:child_process';
import vm from 'node:vm';

const source=fs.realpathSync(process.argv[2]),output=fs.realpathSync(process.argv[3]);
const html=fs.readFileSync(output,'utf8');
const manifest=JSON.parse(fs.readFileSync(output+'.manifest.json','utf8'));
assert.equal(createHash('sha256').update(html).digest('hex'),manifest.outputSha256);
const scripts=[...html.matchAll(/<script>\n([\s\S]*?)\n<\/script>/gu)];
assert.equal(scripts.length,1);
const script=scripts[0][1].replace(/<\\\/script/giu,'</script');
const require=createRequire(import.meta.url),acorn=require('internal/deps/acorn/acorn/dist/acorn');
const parse=(s,type)=>acorn.parse(s,{ecmaVersion:'latest',sourceType:type});
const tidy=node=>JSON.parse(JSON.stringify(node,(key,value)=>['start','end','loc','range','raw'].includes(key)?undefined:value));
const program=parse(script,'script');
assert.equal(program.body.length,1);
const outer=program.body[0];assert.equal(outer.type,'ExpressionStatement');assert.equal(outer.expression.type,'CallExpression');assert.equal(outer.expression.callee.type,'ArrowFunctionExpression');
const outerBody=outer.expression.callee.body.body;assert.equal(outerBody[0].directive,'use strict');
// Independently derive consumers from the current three source pages, never from the manifest alone.
const pageEntries=[['index.html','app.mjs'],['lab.html','lab-ui.mjs'],['analysis.html','analysis-ui.mjs']];
const expectedModules=new Set(),expectedFiles=new Set(['favicon.svg']),originalIds=[];
function visitSource(name){if(expectedModules.has(name))return;expectedModules.add(name);expectedFiles.add(name);const ast=parse(fs.readFileSync(path.join(source,'dist',name),'utf8'),'module');for(const node of ast.body)if(node.type==='ImportDeclaration')visitSource(node.source.value.slice(2));}
for(const [page,entry] of pageEntries){
 const text=fs.readFileSync(path.join(source,'dist',page),'utf8');expectedFiles.add(page);
 const scripts=[...text.matchAll(/<script\b[^>]*\bsrc="([^"]+)"[^>]*>/gu)];assert.equal(scripts.length,1);assert.equal(scripts[0][1],entry);visitSource(entry);
 const links=[...text.matchAll(/<link\b[^>]*rel="stylesheet"[^>]*href="([^"]+)"[^>]*>/gu)];
 for(const match of links)expectedFiles.add(match[1]);
 const body=/<body\b[^>]*>([\s\S]*?)<\/body>/u.exec(text)[1];
 for(const match of body.matchAll(/\bid="([^"]+)"/gu))originalIds.push(match[1]);
}
assert.equal(new Set(originalIds).size,originalIds.length,'Source DOM IDs must be unique across pages.');
assert.deepEqual([...expectedModules].sort(),manifest.modules.map(module=>module.file).sort(),'Manifest must cover actual consumer module graph.');
assert.deepEqual([...expectedFiles].sort(),manifest.sourceFiles.map(file=>file.path.slice(5)).sort(),'Manifest must cover all actual page resources.');
const modules=manifest.modules;
assert.equal(outerBody.length,modules.length+2);
const checked=[];
for(let index=0;index<modules.length;index++){
 const module=modules[index],sourceText=fs.readFileSync(path.join(source,'dist',module.file),'utf8');
 const sourceEntry=manifest.sourceFiles.find(f=>f.path==='dist/'+module.file);
 assert.equal(createHash('sha256').update(sourceText).digest('hex'),sourceEntry.sha256);
 const actual=outerBody[index+1];assert.equal(actual.type,'VariableDeclaration');assert.equal(actual.kind,'const');assert.equal(actual.declarations.length,1);
 const declaration=actual.declarations[0];assert.equal(declaration.id.name,module.namespace);assert.equal(declaration.init.type,'CallExpression');assert.equal(declaration.init.arguments.length,0);assert.equal(declaration.init.callee.type,'ArrowFunctionExpression');assert.equal(declaration.init.callee.async,false);assert.equal(declaration.init.callee.params.length,0);
 const body=declaration.init.callee.body.body;
 assert.equal(body[0].directive,'use strict');
 const sourceNodes=parse(sourceText,'module').body;
 assert.equal(body.length,sourceNodes.length+2);
 const names=[];
 for(let nodeIndex=0;nodeIndex<sourceNodes.length;nodeIndex++){
  let expected=sourceNodes[nodeIndex];const embedded=body[nodeIndex+1];
  if(expected.type==='ImportDeclaration'){
   const provider=modules.find(m=>m.file===expected.source.value.slice(2));assert.ok(provider);
   assert.equal(embedded.type,'VariableDeclaration');assert.equal(embedded.kind,'const');assert.equal(embedded.declarations.length,1);
   const binding=embedded.declarations[0];assert.equal(binding.init.type,'Identifier');assert.equal(binding.init.name,provider.namespace);assert.equal(binding.id.type,'ObjectPattern');assert.equal(binding.id.properties.length,expected.specifiers.length);
   expected.specifiers.forEach((specifier,i)=>{const property=binding.id.properties[i];assert.equal(property.type,'Property');assert.equal(property.computed,false);assert.equal(property.key.name,specifier.imported.name);assert.equal(property.value.name,specifier.local.name);});
  }else{
   if(expected.type==='ExportNamedDeclaration'){
    expected=expected.declaration;
    if(expected.type==='FunctionDeclaration')names.push(expected.id.name);
    else expected.declarations.forEach(d=>names.push(d.id.name));
   }
   assert.deepEqual(tidy(embedded),tidy(expected),`${module.file} statement ${nodeIndex} differs from source AST`);
  }
 }
 const returnNode=body.at(-1);assert.equal(returnNode.type,'ReturnStatement');assert.equal(returnNode.argument.type,'ObjectExpression');assert.equal(returnNode.argument.properties.length,names.length);
 returnNode.argument.properties.forEach((property,i)=>{assert.equal(property.type,'Property');assert.equal(property.shorthand,true);assert.equal(property.key.name,names[i]);assert.equal(property.value.name,names[i]);});
 assert.deepEqual(names,module.exports);
 checked.push({file:module.file,namespace:module.namespace,sourceStatements:sourceNodes.length,sourceSha256:sourceEntry.sha256,unchangedExecutableAst:true,independentStrictScope:true});
}
const syntax=spawnSync(process.execPath,['--check','-'],{input:script,encoding:'utf8'});assert.equal(syntax.status,0,syntax.stderr);

// Non-UI declarations are taken from the exact final script, not rebuilt from the source.
const uiEntries=new Set(pageEntries.map(([,entry])=>entry));
const runtimeModules=modules.filter(module=>!uiEntries.has(module.file));
const embeddedDeclarations=runtimeModules.map(module=>{
 const node=outerBody.find(n=>n.type==='VariableDeclaration'&&n.declarations[0].id.name===module.namespace);
 assert.ok(node);return script.slice(node.start,node.end);
}).join('\n');
const embeddedFactory=new Function(`${embeddedDeclarations}\nreturn {engine:__offline_engine,lab:__offline_lab_core,analysis:__offline_analysis_core,data:__offline_analysis_data,demo:__offline_demo_core,guide:__offline_guide_core};`);
const embedded=embeddedFactory();
const original=Object.fromEntries(await Promise.all([['engine','engine.mjs'],['lab','lab-core.mjs'],['analysis','analysis-core.mjs'],['data','analysis-data.mjs'],['demo','demo-core.mjs'],['guide','guide-core.mjs']].map(async([key,file])=>[key,await import(path.join(source,'dist',file))])));
const runtime=[];
for(const mode of ['basic','advanced']){
 const config={scenarioId:'lunch-rush',mode,sampleCount:20,startSeed:1000};
 const options={batchSize:17,yieldControl:async()=>{}};
 const actual=await embedded.lab.runExperiment(config,options);
 const expected=await original.lab.runExperiment(config,options);
 assert.deepEqual(actual,expected,`${mode}: embedded results differ`);
 assert.equal(embedded.lab.toJson(actual),original.lab.toJson(expected));
 assert.equal(embedded.lab.toCsv(actual),original.lab.toCsv(expected));
 runtime.push({config,rounds:actual.totalRuns,fullResultEqualsOriginal:true,csvEqualsOriginal:true,jsonEqualsOriginal:true});
}
assert.deepEqual(embedded.data.ANALYSIS_DATA,original.data.ANALYSIS_DATA);
const analysisReplay=[],demoReplay=[];
for(const scenario of original.engine.PRESET_SCENARIOS){
 for(const strategy of original.lab.getStrategies('basic')){
  const actual=embedded.analysis.analyzeScenario(scenario,strategy.allocation);
  const expected=original.analysis.analyzeScenario(scenario,strategy.allocation);
  assert.deepEqual(actual,expected);analysisReplay.push({scenarioId:scenario.id,strategy:strategy.id,equalsOriginal:true});
 }
 const actualReference=embedded.analysis.getReferenceScenario(embedded.data.ANALYSIS_DATA,scenario.id);
 const expectedReference=original.analysis.getReferenceScenario(original.data.ANALYSIS_DATA,scenario.id);
 assert.deepEqual(embedded.analysis.marginalAnalysis(actualReference.advanced),original.analysis.marginalAnalysis(expectedReference.advanced));
 for(const mode of ['basic','advanced']){
  const actual=embedded.demo.createDemoSession(scenario.id,mode),expected=original.demo.createDemoSession(scenario.id,mode);
  while(actual.status==='running')embedded.demo.advanceDemo(actual,0.2);
  while(expected.status==='running')original.demo.advanceDemo(expected,1.25);
  assert.deepEqual(embedded.demo.getDemoComparison(actual),original.demo.getDemoComparison(expected));
  demoReplay.push({scenarioId:scenario.id,mode,equalsOriginal:true,profit:embedded.demo.getDemoComparison(actual).result.profit});
 }
}
const noStorage=()=>{throw new Error('Storage denied');};
const embeddedGuide=embedded.guide.createGuide({getStorage:noStorage}),originalGuide=original.guide.createGuide({getStorage:noStorage});
for(const action of ['state','next','later','open','skip','open','next','next','next'])assert.deepEqual(embeddedGuide[action](),originalGuide[action]());
// Exercise the exact final router with a minimal DOM adapter; this is not browser QA.
const routerNode=outerBody.at(-1);assert.equal(routerNode.type,'ExpressionStatement');
const routerText=script.slice(routerNode.start,routerNode.end);
let pauseClicks=0,cancelClicks=0,scrolls=0,resizes=0;
const routeViews=Object.fromEntries(['game','lab','analysis'].map(key=>[key,{hidden:false,contains:target=>target?.view===key}]));
const fakeNodes={
 'offline-game-view':routeViews.game,'offline-lab-view':routeViews.lab,'offline-analysis-view':routeViews.analysis,
 'pause-button':{disabled:false,textContent:'暫停',click(){pauseClicks++;this.textContent='繼續營業';}},
 'lab-cancel':{disabled:true,click(){cancelClicks++;this.disabled=true;}},
 'demand-title':{view:'analysis',scrollIntoView(){scrolls++;}},
 'workbench':{view:'game',scrollIntoView(){scrolls++;}},
};
const routeHandlers={};const fakeDocument={title:'',getElementById:id=>fakeNodes[id]??null};
const fakeWindow={location:{hash:''},addEventListener:(name,fn)=>{routeHandlers[name]=fn;},dispatchEvent:()=>{resizes++;},scrollTo:()=>{scrolls++;}};
vm.runInNewContext(routerText,{document:fakeDocument,window:fakeWindow,requestAnimationFrame:fn=>fn(),Event:class {constructor(type){this.type=type;}}});
function routeTo(hash,key){fakeWindow.location.hash=hash;routeHandlers.hashchange();for(const [name,view] of Object.entries(routeViews))assert.equal(view.hidden,name!==key,`Route ${hash}: wrong visible page`);}
routeTo('#analysis','analysis');assert.equal(pauseClicks,1);
routeTo('#lab','lab');assert.equal(pauseClicks,1);
fakeNodes['lab-cancel'].disabled=false;routeTo('#demand-title','analysis');assert.equal(cancelClicks,1);
routeTo('#workbench','game');routeTo('#__proto__','game');routeTo('#constructor','game');routeTo('#unknown-hash','game');
assert.ok(resizes>=8&&scrolls>=4);
// Independent static resource/ID checks: JS and CSS are removed before HTML inspection.
const cssBlocks=[...html.matchAll(/<style>\n([\s\S]*?)\n<\/style>/gu)];assert.equal(cssBlocks.length,1);
for(const file of manifest.cssFiles){const sourceCss=fs.readFileSync(path.join(source,'dist',file),'utf8');assert.ok(cssBlocks[0][1].includes('/* OFFLINE CSS: '+file+' */\n'+sourceCss),`CSS differs: ${file}`);}
const staticHtml=html.replace(/<script>[\s\S]*?<\/script>/gu,'').replace(/<style>[\s\S]*?<\/style>/gu,'');
const ids=[...staticHtml.matchAll(/\bid="([^"]+)"/gu)].map(match=>match[1]);
assert.deepEqual([...ids].sort(),[...originalIds,'offline-game-view','offline-lab-view','offline-analysis-view'].sort(),'Final DOM IDs differ from source pages.');
assert.equal(new Set(ids).size,ids.length);
assert.ok(!/\b(?:src|srcset|poster)="(?!data:)/u.test(staticHtml),'Automatic external HTML resource remains.');
assert.ok(!/<link[^>]+rel="stylesheet"/u.test(staticHtml));
assert.equal((staticHtml.match(/<link\b/gu)||[]).length,1,'Only data favicon should remain.');
assert.ok(!/<a[^>]+href="(?:index|lab|analysis)\.html/u.test(staticHtml),'A multi-file page link remains.');
for(const snapshot of manifest.sourceFiles){const bytes=fs.readFileSync(path.join(source,snapshot.path));assert.equal(bytes.length,snapshot.bytes);assert.equal(createHash('sha256').update(bytes).digest('hex'),snapshot.sha256);}
assert.equal(modules.filter(module=>module.file==='engine.mjs').length,1);
console.log(JSON.stringify({status:'PASS',output,sha256:manifest.outputSha256,verifierSha256:createHash('sha256').update(fs.readFileSync(new URL(import.meta.url))).digest('hex'),parser:acorn.version,syntaxCheckExitCode:syntax.status,actualConsumerModuleCount:expectedModules.size,modules:checked,embeddedRuntime:runtime,analysisReplay,demoReplay,guideStorageDeniedReplay:true,routerReplay:{routes:8,pauseClicks,cancelClicks,hashPrototypeNamesSafelyFallback:true},staticDomIdCount:ids.length,duplicateIds:[],automaticExternalResources:[],browserUiVerification:'NOT_PERFORMED_BY_THIS_CHECK',fileOriginVerification:'NOT_VERIFIED'},null,2));
