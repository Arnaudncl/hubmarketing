import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {createArticlePreparationRouter} from './router.js';
import {newArticle,articleErrors,extractArticles,referenceAt,csvCell,exportValues} from '../../../public/articles/logic.js';
import {canAccessApp} from '../campaigns/applications.js';
import {appsFor} from '../portal/apps.js';

test('articles : champs obligatoires, doublons et export typé',()=>{
  const a=newArticle({houseRef:'HOUSE-000001',ref:'FOURN-001',designation:'Bureau',famille:'ARTBUR',qty:2,price:11.66});
  assert.deepEqual(articleErrors(a,[a]),[]);
  assert.ok(articleErrors({...a,qty:''},[a]).some(e=>e.includes('Quantité')));
  assert.ok(articleErrors({...a,qty:-1},[a]).some(e=>e.includes('Quantité')));
  assert.ok(articleErrors({...a,price:''},[a]).some(e=>e.includes('Prix')));
  assert.ok(articleErrors({...a,price:'NaN'},[a]).some(e=>e.includes('Prix')));
  assert.ok(articleErrors({...a,famille:''},[a]).some(e=>e.includes('Famille')));
  const b=newArticle({...a,id:'autre',ref:' fourn-001 '});
  assert.equal(articleErrors(a,[a,b]).filter(e=>e.includes('double')).length,2);
  assert.equal(exportValues([a])[0][10],23.32);
  assert.equal(referenceAt(999999,1),'1000000');assert.equal(referenceAt(953052,2),'953054');
  assert.ok(articleErrors({...a,houseRef:'1'.repeat(19)},[a]).some(e=>e.includes('18 caractères')));
  assert.equal(referenceAt(-1,0),'');
  assert.equal(referenceAt(1.3,0),'');
  assert.equal(csvCell('=HYPERLINK("x")'),'"\'=HYPERLINK(""x"")"');
});
test('PDF : catégories spécifiques, prix, absence de quantités inventées et doublons conservés',()=>{
  const text='G-XL25103102T MGO Side Table 60 x 40 x 41.5 cm $4.17\nG-XL25103102T MGO Side Table 60 x 40 x 41.5 cm $4.17';
  const rows=extractArticles([{page:3,text}]);
  assert.equal(rows.length,2);assert.equal(rows[0].price,4.17);assert.equal(rows[0].qty,'');
  assert.match(rows[0].designation,/MGO/);assert.equal(rows[0].page,3);
  assert.notEqual(rows[0].id,rows[1].id);
});
test('articles : accès séparé, défaut HOUSE_TEST, refus sans session et révocation immédiate',async t=>{
  let user={username:'test',permissions:new Set(['view']),applications:{articles:true}};
  const app=express();app.use(createArticlePreparationRouter({identify:()=>user?{who:user}:{status:401,error:'Connexion requise.'}}));
  const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));t.after(()=>new Promise(r=>server.close(r)));
  const url='http://127.0.0.1:'+server.address().port+'/me';
  let res=await fetch(url);assert.equal(res.status,200);const data=await res.json();assert.equal(data.defaultDatabase,'HOUSE_TEST');assert.deepEqual(data.databases,['HOUSE_TEST','HOUSE']);assert.equal(res.headers.get('cache-control'),'no-store');
  assert.ok(appsFor(user).some(a=>a.id==='articles'));assert.equal(canAccessApp({permissions:new Set(['labels.print'])},'articles'),false);
  user.applications.articles=false;assert.equal((await fetch(url)).status,403);assert.ok(!appsFor(user).some(a=>a.id==='articles'));
  user=null;assert.equal((await fetch(url)).status,401);
});

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
async function apiFixture(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'house-native-api-'));
  const user={username:'a',permissions:new Set(['admin'])};const state={executions:0,conflict:false,throwExecute:false,result:null,calls:[]};
  const nativeClient=async input=>{state.calls.push(input);if(input.operation==='prepare')return {ok:true,database:input.database,lines:input.lines.map((l,i)=>({...l,articleRef:String(100001+i),isNew:!state.conflict,conflict:state.conflict?'Existe déjà':''}))};
    if(input.operation==='execute'){state.executions++;await new Promise(r=>setTimeout(r,30));if(state.throwExecute)throw new Error('Coupure réseau');return state.result={ok:true,state:'completed',database:input.database,requestId:input.requestId,lines:input.lines.map(l=>({...l,verified:true}))};}
    if(input.operation==='receipt')return state.result||{ok:false,notFound:true,database:input.database};
    return {ok:true,database:input.database};};
  const app=express();app.use(express.json());app.use(createArticlePreparationRouter({identify:()=>({who:user}),dataDir:dir,nativeClient}));const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
  t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));fs.rmSync(dir,{recursive:true,force:true});});
  const call=async(route,body,headers={})=>{const res=await fetch('http://127.0.0.1:'+server.address().port+route,{method:body?'POST':'GET',headers:{'Content-Type':'application/json',...headers},body:body?JSON.stringify(body):undefined});return {status:res.status,body:await res.json()};};
  const payload={database:'HOUSE_TEST',supplierCtNum:'F001',deviseCode:'USD',rows:[{id:'r1',ref:'FOURN-001',designation:'Article test',famille:'ARTUST',barcode:'',price:0,qty:1}]};
  return {state,user,call,payload,dir};
}
test('création native : confirmation de la base, contenu serveur immuable et double envoi',async t=>{
  const {call,payload,state}=await apiFixture(t);const prepared=await call('/prepare',payload);assert.equal(prepared.status,200);const id=prepared.body.previewId;
  assert.equal((await call('/execute',{previewId:id,confirmDatabase:'HOUSE'})).status,400);assert.equal(state.executions,0);
  const body={previewId:id,confirmDatabase:'HOUSE_TEST',lines:[{articleRef:'INJECTION'}],database:'HOUSE'};
  const results=await Promise.all([call('/execute',body),call('/execute',body)]);assert.ok(results.every(r=>r.body.ok));assert.equal(state.executions,1);
  assert.equal(state.calls.find(c=>c.operation==='execute').database,'HOUSE_TEST');assert.equal(state.calls.find(c=>c.operation==='execute').lines[0].articleRef,'100001');
  assert.equal((await call('/execute',body)).body.requestId,id);assert.equal(state.executions,1);assert.equal((await call('/requests/'+id)).body.ok,true);
});
test('articles : préparer et créer sont des droits distincts, comme articles et commandes',async t=>{
  const {call,payload,user,state}=await apiFixture(t);const as=(...rights)=>{user.permissions=new Set(rights);user.applications={articles:true};};
  as('articles.create');assert.equal((await call('/prepare',payload)).status,403);
  as('articles.prepare');const prepared=await call('/prepare',payload);assert.equal(prepared.status,200);
  const body={previewId:prepared.body.previewId,confirmDatabase:'HOUSE_TEST'};
  assert.equal((await call('/execute',body)).status,403);assert.equal(state.executions,0);
  for(const route of ['/order/prepare','/order/execute'])assert.equal((await call(route,{database:'HOUSE_TEST'})).body.code,'RIGHT_FORBIDDEN');
  assert.deepEqual((await call('/me')).body.rights,['articles.prepare']);
  as('articles.create');assert.equal((await call('/execute',body)).status,200);assert.equal(state.executions,1);
});
test('création native : accès par compte, entrées, doublons, origine et base inconnue',async t=>{
  const {call,payload,state,user}=await apiFixture(t);
  assert.equal((await call('/prepare',{...payload,database:'master'})).status,400);assert.equal((await call('/prepare',{...payload,rows:[{...payload.rows[0],qty:''}]})).status,400);
  assert.equal((await call('/prepare',payload,{Origin:'http://evil.example'})).status,403);
  const prepared=await call('/prepare',payload);user.username='autre';assert.equal((await call('/execute',{previewId:prepared.body.previewId,confirmDatabase:'HOUSE_TEST'})).status,403);user.username='a';
  state.conflict=true;const conflict=await call('/prepare',payload);assert.equal((await call('/execute',{previewId:conflict.body.previewId,confirmDatabase:'HOUSE_TEST'})).status,400);assert.equal(state.executions,0);
});
test('création native : expiration et coupure sans renvoi automatique',async t=>{
  const {call,payload,state,dir}=await apiFixture(t);let prepared=await call('/prepare',payload);const file=path.join(dir,'requests',prepared.body.previewId+'.json'),entry=JSON.parse(fs.readFileSync(file,'utf8'));entry.createdAt='2020-01-01T00:00:00Z';fs.writeFileSync(file,JSON.stringify(entry));
  assert.equal((await call('/execute',{previewId:entry.id,confirmDatabase:'HOUSE_TEST'})).status,400);
  prepared=await call('/prepare',payload);state.throwExecute=true;const body={previewId:prepared.body.previewId,confirmDatabase:'HOUSE_TEST'};assert.equal((await call('/execute',body)).body.uncertain,true);assert.equal((await call('/execute',body)).body.uncertain,true);assert.equal(state.executions,1);
});
test('création native : la référence article du brouillon est transmise au pont Sage',async t=>{
  const {call,payload,state}=await apiFixture(t);
  await call('/prepare',{...payload,rows:[{...payload.rows[0],houseRef:' 953052 '}]});
  assert.equal(state.calls.find(c=>c.operation==='prepare').lines[0].articleRef,'953052');
  assert.equal((await call('/prepare',{...payload,rows:[{...payload.rows[0],houseRef:'9'.repeat(19)}]})).status,400);
});
import {pdfGrid,sheetGrid,guessHeaderRow,guessMapping,applyMapping,parseNumber,mappingSignature} from '../../../public/articles/mapping.js';
test('mapping manuel : Excel, en-tête détecté, colonnes choisies et nombres',()=>{
  const grid=sheetGrid([['PROFORMA GUANDAXING'],['Item No.','Description','EAN','Qty (pcs)','Unit Price USD'],['cwg-30','Storage Cabinet','3760000000017','12','$1,234.50'],['','Sous-total','','','$9.00'],['MGO-2','Side Table','',4,'4,17']]);
  const header=guessHeaderRow(grid);assert.equal(header,1);
  const map=guessMapping(grid,header);assert.deepEqual(map,{barcode:2,qty:3,price:4,original:1,ref:0});
  const rows=applyMapping(grid,{headerRow:header,map});assert.equal(rows.length,2);
  assert.equal(rows[0].ref,'CWG-30');assert.equal(rows[0].designation,'Armoire de rangement');assert.equal(rows[0].barcode,'3760000000017');assert.equal(rows[0].qty,12);assert.equal(rows[0].price,1234.5);
  assert.equal(rows[1].price,4.17);assert.equal(applyMapping(grid,{headerRow:header,map:{...map,ref:undefined}}).length,0);
  const manual=applyMapping(grid,{headerRow:header,map:{ref:1,price:4}});assert.equal(manual[0].ref,'STORAGE CABINET');assert.equal(manual[0].qty,'');
  assert.equal(mappingSignature(grid,header),'item no.|description|ean|qty (pcs)|unit price usd');
  assert.equal(parseNumber('1 234,56 €'),1234.56);assert.equal(parseNumber('abc'),'');
});
test('mapping manuel : colonnes PDF alignées sur les positions',()=>{
  const it=(str,x,y)=>({str,x,y});
  const grid=pdfGrid([{page:2,items:[it('Item',40,700),it('Description',120,700),it('Price',400,700),it('CWG3024144L',40,680),it('Storage',120,680),it('Cabinet',160,680),it('$11.66',402,680)]}]);
  assert.equal(grid.columns,4);assert.deepEqual(grid.rows[1].cells.filter(Boolean),['CWG3024144L','Storage','Cabinet','$11.66']);
  const rows=applyMapping(grid,{headerRow:0,map:{ref:0,original:1,price:3}});assert.equal(rows[0].page,2);assert.equal(rows[0].price,11.66);
});
import {draftValues,DRAFT_HEADINGS} from '../../../public/articles/logic.js';
import {draftMapping} from '../../../public/articles/mapping.js';
test('brouillon Excel : export non validé puis réimport à l’identique',()=>{
  const a=newArticle({houseRef:'953053',ref:'CWG-1',designation:'Bureau chêne',original:'Desk',famille:'ARTBUR',barcode:'3760000000017',dimensions:'60 x 40 x 75 cm',matiere:'Chêne',qty:'',price:11.66,page:2});
  const b=newArticle({houseRef:'953054',ref:'CWG-2',designation:'',original:'Storage Rack',famille:'',qty:3,price:''});
  const grid=sheetGrid([DRAFT_HEADINGS,...draftValues([a,b])]),header=guessHeaderRow(grid);assert.equal(header,0);
  const map=draftMapping(grid,header);assert.ok(map&&!('houseRef' in map));
  const back=applyMapping(grid,{headerRow:header,map});assert.equal(back.length,2);
  for(const k of ['ref','designation','original','famille','barcode','dimensions','matiere','qty','price'])assert.equal(String(back[0][k]),String(a[k]),k);
  assert.equal(back[0].page,'2');assert.equal(back[1].designation,'');assert.equal(back[1].qty,3);assert.equal(back[1].price,'');assert.equal(back[0].validated,false);
  const kept=applyMapping(grid,{headerRow:header,map:{...map,houseRef:0}});assert.equal(kept[0].houseRef,'953053');assert.equal(kept[0].manualRef,true);
  assert.equal(draftMapping(sheetGrid([['Ref','Prix']]),0),null);
});
import {normalizeDesignation,parseSuggestions} from './router.js';
import {localSuggestions} from '../../../public/articles/logic.js';
test('désignations : style Sage (majuscules, sans accents, 69 caractères) et réponse IA',()=>{
  assert.equal(normalizeDesignation('  Étagère  murale chêne – 60 x 20 cm '),'ETAGERE MURALE CHENE – 60 X 20 CM');
  assert.equal(normalizeDesignation('x'.repeat(80)).length,69);assert.equal(normalizeDesignation('Bœuf'),'BOEUF');
  const parsed=parseSuggestions('```json\n{"a":["Table basse chêne 60X60CM","TABLE BASSE CHENE 60X60CM","Table basse"],"b":"oops"}\n```',['a','b','c']);
  assert.deepEqual(parsed.a,['TABLE BASSE CHENE 60X60CM','TABLE BASSE']);assert.deepEqual(parsed.b,[]);assert.deepEqual(parsed.c,[]);
  assert.throws(()=>parseSuggestions('pas de json',['a']),/illisible/);
  assert.deepEqual(localSuggestions({original:'Storage Cabinet',designation:'',dimensions:'29.1 x 23.5 x 144 cm',matiere:'Métal'}),['ARMOIRE DE RANGEMENT METAL 29.1X23.5X144CM','ARMOIRE DE RANGEMENT 29.1X23.5X144CM','ARMOIRE DE RANGEMENT METAL']);
  const a=newArticle({houseRef:'1',ref:'R1',designation:'X'.repeat(70),famille:'ARTUST',qty:1,price:1});assert.ok(articleErrors(a,[a]).some(e=>e.includes('69')));
});
test('lectures Sage : prochaine référence, références existantes, propositions et refus de recréer',async t=>{
  const {call,payload}=await apiFixture(t);
  assert.equal((await call('/next-ref?database=HOUSE_TEST')).status,503);
});
async function sageFixture(t,{suggest}={}){
  const user={username:'a',permissions:new Set(['admin'])},seen={};
  const sage={nextRef:async db=>{seen.next=db;return 953052;},lookup:async(db,refs)=>{seen.lookup={db,refs};return [{supplierRef:'KD3330',supplierCtNum:'40CMP',supplierName:'CMP',principal:1,priceDev:'3.75',currency:'EUR',articleRef:'953051',designation:'PLANCHE A DECOUPER',familyCode:'ARTUST',barcode:'3664944322498',dormant:0}];},familyStats:async(db,words)=>{seen.words=words;return {stats:[{word:'BUREAU',familyCode:'MEUBUR',n:31,starts:30}],labels:{MEUBUR:'MEUBLE BUREAU'}};},examples:async(db,f)=>{seen.examples=f;return [{familyCode:'ARTUST',designation:'COUPE FRITES ET POMMES 3 LAMES M18'}];}};
  const app=express();app.use(express.json());app.use(createArticlePreparationRouter({identify:()=>({who:user}),sage,suggest}));const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
  t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));});
  const call=async(route,body)=>{const res=await fetch('http://127.0.0.1:'+server.address().port+route,{method:body?'POST':'GET',headers:{'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});return {status:res.status,body:await res.json()};};
  return {call,seen};
}
test('lectures Sage : routes next-ref, lookup et suggest',async t=>{
  let prompt;const {call,seen}=await sageFixture(t,{suggest:async p=>{prompt=p;return '{"r1":["Étagère murale chêne 60X20CM"]}';}});
  let r=await call('/next-ref?database=HOUSE_TEST');assert.equal(r.body.nextArRef,'953052');assert.equal(seen.next,'HOUSE_TEST');
  assert.equal((await call('/next-ref?database=master')).status,400);
  r=await call('/lookup',{database:'HOUSE',refs:[' kd3330 ','KD3330','INCONNU']});assert.deepEqual(seen.lookup,{db:'HOUSE',refs:['KD3330','INCONNU']});
  assert.equal(r.body.matches.KD3330[0].articleRef,'953051');assert.equal(r.body.matches.KD3330[0].priceDev,3.75);assert.equal(r.body.matches.KD3330[0].principal,true);assert.equal(r.body.matches.INCONNU,undefined);
  assert.equal((await call('/lookup',{database:'HOUSE',refs:[]})).status,400);
  r=await call('/suggest',{database:'HOUSE_TEST',lines:[{id:'r1',original:'Wall shelf oak',famille:'artust',dimensions:'60x20cm'}]});
  assert.deepEqual(r.body.suggestions.r1,['ETAGERE MURALE CHENE 60X20CM']);assert.deepEqual(seen.examples,['ARTUST']);assert.match(prompt.user,/COUPE FRITES/);assert.match(prompt.system,/69 caractères/);
  assert.equal((await call('/suggest',{database:'HOUSE_TEST',lines:[{id:'r1'}]})).status,400);
  r=await call('/suggest-families',{database:'HOUSE',lines:[{id:'x',designation:"Bureau d'angle"},{id:'y',designation:''}]});assert.deepEqual(seen.words,['BUREAU','ANGLE']);assert.equal(r.body.suggestions.x[0].code,'MEUBUR');assert.equal(r.body.suggestions.y,undefined);
});
test('lectures Sage : assistant absent et articles existants non recréés',async t=>{
  const {call}=await sageFixture(t);
  assert.equal((await call('/suggest',{database:'HOUSE_TEST',lines:[{id:'r1',original:'Desk'}]})).status,503);
  const row={id:'r1',ref:'KD3330',designation:'PLANCHE',famille:'ARTUST',qty:1,price:1};
  assert.match((await call('/prepare',{database:'HOUSE_TEST',supplierCtNum:'F1',deviseCode:'USD',rows:[{...row,sageExisting:{articleRef:'953051'}}]})).body.error,/déjà présent/);
  assert.match((await call('/prepare',{database:'HOUSE_TEST',supplierCtNum:'F1',deviseCode:'USD',rows:[{...row,designation:'X'.repeat(70)}]})).body.error,/69/);
});
import {LIBRES,linesTotal} from '../../../public/articles/logic.js';
import {documentTotal} from '../../../public/articles/mapping.js';
test('informations libres : mapping, contrôles, brouillon et transmission au pont',async t=>{
  assert.deepEqual(LIBRES.map(l=>l.sage),['DOUANE','TAXE','UNITE PAR COLIS','NB COLIS ','CBM','Longueur','Profondeur Largeur','Hauteur','Temps de montage','Coloris']);
  const grid=sheetGrid([['Item No.','Description','PCS/CTN','CTNS','CBM','Colour','HS Code','Qty','Unit Price'],['AB-12','Desk','6','2','0,125','White','94036090','12','10.5']]);
  const map=guessMapping(grid,0);assert.equal(map.libre_uniteColis,2);assert.equal(map.libre_nbColis,3);assert.equal(map.libre_cbm,4);assert.equal(map.libre_coloris,5);assert.equal(map.libre_douane,6);assert.equal(map.qty,7);assert.equal(map.price,8);
  const [row]=applyMapping(grid,{headerRow:0,map});assert.equal(row.libre_cbm,0.125);assert.equal(row.libre_coloris,'White');assert.equal(row.libre_uniteColis,'6');
  assert.ok(articleErrors({...row,houseRef:'1',designation:'BUREAU',famille:'ARTBUR',libre_douane:'12345678901'},[row]).some(e=>e.includes('Douane')));
  assert.ok(articleErrors({...row,houseRef:'1',designation:'BUREAU',famille:'ARTBUR',libre_cbm:'abc'},[row]).some(e=>e.includes('CBM')));
  const back=applyMapping(sheetGrid([DRAFT_HEADINGS,...draftValues([{...row,houseRef:'1'}])]),{headerRow:0,map:draftMapping(sheetGrid([DRAFT_HEADINGS]),0)});assert.equal(back[0].libre_coloris,'White');assert.equal(back[0].libre_cbm,0.125);
  assert.ok(draftMapping(sheetGrid([DRAFT_HEADINGS.slice(0,12)]),0),'ancien brouillon sans informations libres reconnu');
  const {call,payload,state}=await apiFixture(t);
  await call('/prepare',{...payload,rows:[{...payload.rows[0],libre_nbColis:'2',libre_cbm:'0,5',libre_coloris:'Blanc'}]});
  assert.deepEqual(state.calls.find(c=>c.operation==='prepare').lines[0].infosLibres,{'NB COLIS ':'2','CBM':'0.5','Coloris':'Blanc'});
  assert.match((await call('/prepare',{...payload,rows:[{...payload.rows[0],libre_taxe:'12345678901'}]})).body.error,/TAXE/);
});
test('total proforma : total des lignes et total lu dans le document',()=>{
  assert.equal(linesTotal([{qty:3,price:'10.1'},{qty:'2',price:0.05},{qty:'',price:5}]),30.4);
  const grid=sheetGrid([['Item','Qty','Price','Amount'],['A-1',2,'5','10'],['','SUB TOTAL','','10'],['','TOTAL USD','','1 234,50']]);assert.equal(documentTotal(grid,0),1234.5);
  assert.equal(documentTotal(pdfGrid([{page:1,items:[{str:'TOTAL',x:10,y:100},{str:'120 PCS',x:200,y:100},{str:'USD 1,234.50',x:300,y:100}]}]),-1),1234.5);
  assert.equal(documentTotal(sheetGrid([['Item','Price'],['A',1]]),0),null);
});
import {familyScores,designationWords} from './router.js';
test('familles proposées : mots de la désignation et statistiques du catalogue (BUREAU → MEUBUR)',()=>{
  assert.deepEqual(designationWords('Étagère de rangement métal 60X40CM'),['ETAGERE','RANGEMENT','METAL']);
  // Chiffres relevés dans HOUSE le 27/10/2026.
  const stats=[{word:'BUREAU',familyCode:'MEUBUR',n:31,starts:30},{word:'BUREAU',familyCode:'CHAIBUR',n:11,starts:0},{word:'ETAGERE',familyCode:'MEURAN',n:16,starts:16},{word:'ETAGERE',familyCode:'MEUBIB',n:4,starts:4},{word:'METAL',familyCode:'DECLUM',n:10,starts:0},{word:'METAL',familyCode:'MEURAN',n:5,starts:0},{word:'CHAISE',familyCode:'CHAIBUR',n:20,starts:20}];
  const out=familyScores([{id:'a',designation:'Bureau chêne 120X60CM'},{id:'b',designation:'ETAGERE METAL'},{id:'c',designation:'CHAISE DE BUREAU'},{id:'d',designation:'XYZ'}],stats,{MEUBUR:'MEUBLE BUREAU'});
  assert.equal(out.a[0].code,'MEUBUR');assert.equal(out.a[0].label,'MEUBLE BUREAU');assert.ok(out.a[0].share>80);
  assert.equal(out.b[0].code,'MEURAN');assert.equal(out.c[0].code,'CHAIBUR');assert.deepEqual(out.d,[]);
});
test('propositions : « Import manuel » n’est pas une description',()=>{
  assert.deepEqual(localSuggestions({original:'Import manuel',designation:'',dimensions:'60 x 40 cm',matiere:''}),[]);
  assert.deepEqual(localSuggestions({original:'Article à identifier',designation:'',dimensions:'',matiere:''}),[]);
  assert.deepEqual(localSuggestions({original:'Import manuel',designation:'Bureau',dimensions:'',matiere:''}),['BUREAU']);
});
import {mergePrepared} from './router.js';
test('préparation : les informations libres et le catalogue ne sont plus perdus entre prévisualisation et création',async t=>{
  const merged=mergePrepared([{id:'a',infosLibres:{'NB COLIS ':'2'},catalogue:['MEUBLE','BUREAU'],articleRef:'1'}],[{id:'a',articleRef:'953060',isNew:true,conflict:''}]);
  assert.deepEqual(merged[0].infosLibres,{'NB COLIS ':'2'});assert.deepEqual(merged[0].catalogue,['MEUBLE','BUREAU']);assert.equal(merged[0].articleRef,'953060');
  const {call,payload,state}=await apiFixture(t);
  const prepared=await call('/prepare',{...payload,rows:[{...payload.rows[0],libre_coloris:'Blanc',catalogue:['MEUBLE','BUREAU']}]});
  await call('/execute',{previewId:prepared.body.previewId,confirmDatabase:'HOUSE_TEST'});
  const sent=state.calls.find(c=>c.operation==='execute').lines[0];assert.deepEqual(sent.infosLibres,{'Coloris':'Blanc'});assert.deepEqual(sent.catalogue,['MEUBLE','BUREAU']);
});
test('bon de commande : contrôles, confirmation de la base, consultation sans envoi et envoi unique',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'house-order-'));const calls=[];
  const nativeClient=async input=>{calls.push(input);if(input.operation==='order'){await new Promise(r=>setTimeout(r,30));return {ok:true,state:'completed',database:input.database,requestId:input.requestId,piece:'FIBC000410',lines:input.order.lines.length};}return {ok:false,notFound:true,database:input.database};};
  const sage={orderOptions:async()=>({depots:[{no:2,label:'NORMANDIE'}],buyers:[{no:1,nom:'Mimsy',prenom:'DALY'}],defaultDepot:2,defaultBuyer:1,catalogues:[]}),orderCheck:async(db,piece)=>({doType:12,supplierCtNum:'40TOE',lines:1,quantity:12,depot:2,buyer:1,reference:'PI-1'}),familyCatalogues:async()=>[{familyCode:'MEUBUR',catalogue1:'MEUBLE',catalogue2:'BUREAU',n:33,total:33}]};
  const app=express();app.use(express.json());app.use(createArticlePreparationRouter({identify:()=>({who:{username:'a',permissions:new Set(['admin'])}}),dataDir:dir,nativeClient,sage}));const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
  t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));fs.rmSync(dir,{recursive:true,force:true});});
  const call=async(route,body)=>{const res=await fetch('http://127.0.0.1:'+server.address().port+route,{method:body?'POST':'GET',headers:{'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});return {status:res.status,body:await res.json()};};
  assert.deepEqual((await call('/family-catalogues',{database:'HOUSE',families:['meubur']})).body.catalogues.MEUBUR,{path:['MEUBLE','BUREAU'],share:100});
  const order={database:'HOUSE_TEST',supplierCtNum:'40toe',depot:2,buyer:1,reference:'PI-1',lines:[{articleRef:'953051',qty:12,price:3.75}]};
  assert.equal((await call('/order/prepare',{...order,buyer:9})).status,400);assert.equal((await call('/order/prepare',{...order,lines:[{articleRef:'953051',qty:0,price:1}]})).status,400);
  assert.equal((await call('/order/prepare',{...order,lines:[order.lines[0],order.lines[0]]})).status,400);assert.equal((await call('/order/prepare',{...order,reference:'X'.repeat(18)})).status,400);
  const prepared=await call('/order/prepare',order);assert.equal(prepared.body.supplierCtNum,'40TOE');assert.equal(prepared.body.total,45);
  const id=prepared.body.orderId;
  assert.equal((await call('/order/'+id)).body.state,'prepared');assert.equal(calls.length,0,'consultation sans envoi');
  assert.equal((await call('/order/execute',{orderId:id,confirmDatabase:'HOUSE'})).status,400);assert.equal(calls.length,0);
  const results=await Promise.all([call('/order/execute',{orderId:id,confirmDatabase:'HOUSE_TEST'}),call('/order/execute',{orderId:id,confirmDatabase:'HOUSE_TEST'})]);
  assert.ok(results.every(r=>r.body.piece==='FIBC000410'&&r.body.verified));assert.equal(calls.filter(c=>c.operation==='order').length,1);
  const sent=calls.find(c=>c.operation==='order');assert.deepEqual(sent.order,{depotIntitule:'NORMANDIE',collaborateurNom:'Mimsy',collaborateurPrenom:'DALY',reference:'PI-1',lines:[{articleRef:'953051',quantity:12,priceDev:3.75}]});assert.equal(sent.deviseCode,'USD');
  assert.equal((await call('/order/'+id)).body.piece,'FIBC000410');assert.equal(calls.filter(c=>c.operation==='order').length,1);
});
test('jauge Sage : avancement réel du pont par compte et par base, effacé en fin d’opération',async t=>{
  let release;const gate=new Promise(r=>{release=r;});
  const nativeClient=async(input,{onProgress}={})=>{onProgress({percent:40,label:'Lecture des références article 1000/2500'});onProgress({percent:30,label:'retour arrière ignoré'});await gate;return {ok:true,database:input.database,fournisseurs:[],familles:[],devises:[]};};
  const user={username:'a',permissions:new Set(['admin'])};
  const app=express();app.use(express.json());app.use(createArticlePreparationRouter({identify:()=>({who:user}),nativeClient}));const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
  t.after(()=>{server.closeAllConnections();return new Promise(r=>server.close(r));});
  const url=route=>'http://127.0.0.1:'+server.address().port+route;
  const pending=fetch(url('/bootstrap?database=HOUSE_TEST'));await new Promise(r=>setTimeout(r,50));
  const during=await (await fetch(url('/progress?database=HOUSE_TEST'))).json();
  assert.equal(during.progress.percent,40);assert.equal(during.progress.operation,'bootstrap');assert.match(during.progress.label,/Lecture des références/);
  assert.equal((await (await fetch(url('/progress?database=HOUSE'))).json()).progress,null);
  release();assert.equal((await pending).status,200);
  assert.equal((await (await fetch(url('/progress?database=HOUSE_TEST'))).json()).progress,null);
  assert.equal((await fetch(url('/progress?database=AUTRE'))).status,400);
});
import {lineAmountGap,amountCheck} from '../../../public/articles/logic.js';

test('proforma : total sans libellé sous la colonne Montant et rapprochement ligne à ligne',()=>{
  const grid=sheetGrid([['REMARKS: if total order quantity less than 1x40HQ, the price will be re-check, valid 30 days'],['Factory Code No.','Title','Order qty','UNIT PRICE','AMOUNT USD','TOTAL CTN'],['CWG3024144L','Storage Cabinet',30,11.66,349.8,30],['J-CWG3430146','Storage Cabinet',0,15.4,0,0],['','','','',349.8,'']]);
  const header=guessHeaderRow(grid),map=guessMapping(grid,header);assert.equal(header,1);assert.equal(map.amount,4);assert.equal(map.price,3);assert.equal(map.original,1);
  assert.equal(documentTotal(grid,header,map),349.8);
  const lines=applyMapping(grid,{headerRow:header,map});assert.deepEqual(lines.map(l=>l.amount),[349.8,0]);
  assert.equal(amountCheck(lines).gaps.length,0);
  lines[1].qty=30;assert.equal(lineAmountGap(lines[1]),462);assert.deepEqual(amountCheck(lines).gaps.map(l=>l.ref),['J-CWG3430146']);
  const extra=newArticle({ref:'AJOUT',qty:2,price:5});assert.equal(lineAmountGap(extra),null);assert.deepEqual(amountCheck([...lines,extra]).outside.map(l=>l.ref),['AJOUT']);
  assert.equal(documentTotal(sheetGrid([['Ref','Qty','Price','Amount'],['A1',2,3,6],['B2',1,4,4]]),0,{ref:0,amount:3}),10);
  assert.equal(documentTotal(sheetGrid([['Ref','Qty','Price'],['A1',2,3],['','Total USD','1 234,50']]),0,{}),1234.5);
});
test('historique : créations relues du compte et de la base, lignes reprises pour un bon de commande',async t=>{
  const {call,payload,user}=await apiFixture(t);
  assert.deepEqual((await call('/history?database=HOUSE_TEST')).body.history,[]);
  const prepared=await call('/prepare',payload);await call('/execute',{previewId:prepared.body.previewId,confirmDatabase:'HOUSE_TEST'});
  const list=(await call('/history?database=HOUSE_TEST')).body.history;
  assert.equal(list.length,1);assert.equal(list[0].count,1);assert.equal(list[0].supplierCtNum,'F001');assert.deepEqual(list[0].orders,[]);
  assert.deepEqual((await call('/history?database=HOUSE')).body.history,[]);
  const detail=(await call('/history/'+list[0].id)).body;
  assert.deepEqual(detail.lines.map(l=>[l.articleRef,l.ref,l.qty,l.price,l.status]),[['100001','FOURN-001',1,0,'Créé']]);
  user.username='b';assert.equal((await call('/history/'+list[0].id)).status,403);assert.deepEqual((await call('/history?database=HOUSE_TEST')).body.history,[]);
});
