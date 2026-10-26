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
