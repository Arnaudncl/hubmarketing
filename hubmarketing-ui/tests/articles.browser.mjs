// PLAYWRIGHT_MODULE may point to an external installation; no Sage writes in this test.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const XLSX=require('xlsx');
const {jsPDF}=require('jspdf');
const publicRoot=path.resolve('public');
let nativeCreateCount=0,lastNativeResult,orderCount=0,lastOrderBody,lastOrderResult;
const nativePreviews=new Map();
const server=http.createServer(async(req,res)=>{try{
  const url=new URL(req.url,'http://localhost');
  if(url.pathname.startsWith('/api/articles/')&&!url.pathname.endsWith('/me')){
    const read=async()=>{let text='';for await(const chunk of req)text+=chunk;return JSON.parse(text||'{}');};let result;
    // Bon de commande et catalogue simulés (avant /prepare et /execute des articles).
    if(url.pathname.endsWith('/history'))result={ok:true,database:url.searchParams.get('database'),history:[{id:'hist-1',createdAt:'2026-10-26T09:00:00Z',supplierCtNum:'F001',count:2,total:120,orders:[{piece:'FIBC000399',orderId:'o-1'}]}]};
    else if(url.pathname.includes('/history/'))result={ok:true,id:'hist-1',database:'HOUSE_TEST',supplierCtNum:'F001',createdAt:'2026-10-26T09:00:00Z',lines:[{id:'a',articleRef:'953070',ref:'KD1',designation:'TABLE',qty:5,price:12,status:'Créé'},{id:'b',articleRef:'953071',ref:'KD2',designation:'CHAISE',qty:3,price:20,status:'Créé'}]};
    else if(url.pathname.endsWith('/progress'))result={ok:true,database:url.searchParams.get('database'),progress:{operation:'execute',percent:60,label:'Création de l’article 3/5 : 100003'}};
    else if(url.pathname.endsWith('/order-options'))result={ok:true,database:url.searchParams.get('database'),depots:[{no:2,label:'NORMANDIE'}],buyers:[{no:1,nom:'Mimsy',prenom:'DALY'}],defaultDepot:2,defaultBuyer:1,catalogues:[{catalogue1:'ART DE TABLE',catalogue2:'USTENSILES'},{catalogue1:'MEUBLE',catalogue2:'BUREAU'}]};
    else if(url.pathname.endsWith('/family-catalogues')){const body=await read();result={ok:true,database:body.database,catalogues:Object.fromEntries(body.families.filter(f=>f==='ARTUST'||f==='MEUBUR').map(f=>[f,f==='ARTUST'?{path:['ART DE TABLE','USTENSILES'],share:99}:{path:['MEUBLE','BUREAU'],share:100}]))};}
    else if(url.pathname.endsWith('/order/prepare')){const body=await read();lastOrderBody=body;result={ok:true,orderId:'11111111-1111-4111-8111-111111111111',database:body.database,supplierCtNum:body.supplierCtNum,reference:body.reference,depot:{no:2,label:'NORMANDIE'},buyer:{no:1,nom:'Mimsy',prenom:'DALY'},lines:body.lines,total:body.lines.reduce((t,l)=>t+l.qty*l.price,0)};}
    else if(url.pathname.endsWith('/order/execute')){const body=await read();orderCount++;result=lastOrderResult={ok:true,state:'completed',database:lastOrderBody.database,orderId:body.orderId,piece:'FIBC000410',lines:lastOrderBody.lines.length,verified:true};}
    else if(url.pathname.includes('/order/'))result=lastOrderResult;
    else if(url.pathname.endsWith('/bootstrap'))result={ok:true,database:url.searchParams.get('database'),nextArRef:'100001',fournisseurs:[{code:'F001',label:'Fournisseur test'}],familles:[{code:'ARTUST',label:'Famille test'}],devises:[{code:'USD',label:'Dollar US'}]};
    else if(url.pathname.endsWith('/prepare')){const body=await read();result={ok:true,previewId:'preview-'+body.database,database:body.database,supplierCtNum:body.supplierCtNum,deviseCode:'USD',lines:body.rows.map((r,i)=>({id:r.id,articleRef:String(100001+i),supplierRef:r.ref,designation:r.designation,familyCode:r.famille,priceDev:r.price,isNew:true,conflict:''}))};nativePreviews.set(result.previewId,result);}
    else if(url.pathname.endsWith('/execute')){const body=await read(),preview=nativePreviews.get(body.previewId);nativeCreateCount++;result=lastNativeResult={ok:true,state:'completed',database:preview.database,requestId:body.previewId,lines:preview.lines.map(r=>({...r,verified:true}))};}
    else if(url.pathname.includes('/requests/'))result=lastNativeResult;
    // Lectures SQL simulées : prochaine référence, référence fournisseur KD3330 déjà connue, propositions IA.
    else if(url.pathname.endsWith('/next-ref'))result={ok:true,database:url.searchParams.get('database'),nextArRef:'100001'};
    else if(url.pathname.endsWith('/lookup')){const body=await read();result={ok:true,database:body.database,checked:body.refs.length,matches:body.refs.includes('KD3330')?{KD3330:[{supplierRef:'KD3330',supplierCtNum:'40CMP',supplierName:'CMP PARIS',principal:true,priceDev:3.75,currency:'EUR',articleRef:'953051',designation:'PLANCHE A DECOUPER M8',familyCode:'ARTUST',barcode:'3664944322498',dormant:false}]}:{}};}
    else if(url.pathname.endsWith('/suggest-families')){const body=await read();result={ok:true,database:body.database,suggestions:Object.fromEntries(body.lines.filter(l=>/bureau/i.test(l.designation)).map(l=>[l.id,[{code:'MEUBUR',label:'MEUBLE BUREAU',share:85},{code:'CHAIBUR',label:'CHAISE BUREAU',share:15}]]))};}
    else if(url.pathname.endsWith('/suggest')){const body=await read();result={ok:true,database:body.database,source:'ia',suggestions:Object.fromEntries(body.lines.map(l=>[l.id,['ETAGERE DE RANGEMENT METAL','ETAGERE METAL 5 NIVEAUX']]))};}
    if(result){res.setHeader('Content-Type','application/json');res.end(JSON.stringify(result));return;}
  }
  if(url.pathname==='/api/articles/me'){res.setHeader('Content-Type','application/json');return res.end(JSON.stringify({username:'test.articles',displayName:'Compte test',databases:['HOUSE_TEST','HOUSE'],defaultDatabase:'HOUSE_TEST'}));}
  if(url.pathname==='/api/portal/me'){res.setHeader('Content-Type','application/json');return res.end(JSON.stringify({apps:[{id:'articles',label:'Création d’articles',href:'/articles/',icon:'fa-box-open',color:'#d52678',description:'Articles'}]}));}
  const vendor='/campagnes/vendor/fontawesome/';const isVendor=url.pathname.startsWith(vendor);const root=isVendor?path.resolve('node_modules/@fortawesome/fontawesome-free'):publicRoot;
  let file=path.resolve(root,isVendor?url.pathname.slice(vendor.length):'.'+decodeURIComponent(url.pathname));
  if(!file.startsWith(root+path.sep)){res.writeHead(403).end();return;}
  if(url.pathname.endsWith('/'))file=path.join(file,'index.html');
  const data=await fs.readFile(file);res.setHeader('Content-Type',({'.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json','.woff2':'font/woff2'})[path.extname(file)]||'application/octet-stream');res.end(data);
}catch{res.writeHead(404).end();}});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
let browser;
try{
  browser=await chromium.launch({channel:'msedge',headless:true});
  const page=await browser.newPage({viewport:{width:1440,height:1000},acceptDownloads:true});
  const errors=[];page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>d.accept());
  const base='http://127.0.0.1:'+server.address().port;
  // Navigation par étapes : un élément masqué est atteint en ouvrant la première étape qui l'affiche.
  const go=n=>page.locator(`#steps [data-step="${n}"]`).click();
  const show=async sel=>{const n=await page.evaluate(s=>{const sec=document.querySelector(s)?.closest('[data-steps]');return sec&&sec.hidden?Number(sec.dataset.steps.split(' ')[0]):0;},sel);if(n)await go(n);return page.locator(sel);};
  const click=async sel=>(await show(sel)).click();
  // Saisie d’un champ du tableau réappliquée tant qu’un rendu asynchrone (lecture Sage simulée) remplace l’élément visé.
  const setField=(field,index,value)=>page.waitForFunction(([field,index,value])=>{const i=document.querySelectorAll('[data-field="'+field+'"]')[index];if(!i)return false;if(i.value!==value){i.value=value;i.dispatchEvent(new Event('change',{bubbles:true}));return false;}return true;},[field,index,value],{polling:100});
  await page.goto(base+'/articles/');await page.locator('#workspace').waitFor({state:'visible'});
  assert.equal(await page.locator('#database').inputValue(),'HOUSE_TEST');
  await page.locator('#loadDemo').click();await page.waitForFunction(()=>Number(document.getElementById('count').textContent)>10);
  const demoCount=Number(await page.locator('#count').textContent());
  await page.locator('#bodyRows tr').first().locator('[data-field="famille"]').fill('ARTUST');await page.locator('#bodyRows tr').first().locator('[data-field="famille"]').press('Tab');
  await page.locator('#bodyRows tr').first().locator('[data-select]').check();await click('#validateSelection');assert.equal(await page.locator('#validated').textContent(),'1');
  const csvWait=page.waitForEvent('download');await click('#csv');const csv=await csvWait;
  assert.match(csv.suggestedFilename(),/HOUSE_TEST/);const csvText=await fs.readFile(await csv.path(),'utf8');assert.equal(csvText.split('\r\n').length,2);assert.match(csvText,/"Base cible"/);assert.match(csvText,/HOUSE_TEST/);
  const xlsxWait=page.waitForEvent('download');await click('#xlsx');const xlsx=await xlsxWait;const book=XLSX.read(await fs.readFile(await xlsx.path()),{type:'buffer'});assert.equal(book.SheetNames.length,2);assert.equal(XLSX.utils.sheet_to_json(book.Sheets['Articles validés'])[0]['Base cible'],'HOUSE_TEST');
  await page.locator('#bodyRows tr').first().locator('[data-field="designation"]').fill('Armoire modifiée');await page.locator('#bodyRows tr').first().locator('[data-field="designation"]').press('Tab');assert.equal(await page.locator('#validated').textContent(),'0');
  await (await show('#database')).selectOption('HOUSE');assert.equal(await page.locator('#count').textContent(),'0');await page.locator('#newArticle').click();assert.equal(await page.locator('#count').textContent(),'1');
  await page.reload();await page.locator('#workspace').waitFor({state:'visible'});assert.equal(await page.locator('#database').inputValue(),'HOUSE_TEST');assert.equal(Number(await page.locator('#count').textContent()),demoCount);assert.equal(await page.locator('#bodyRows tr').first().locator('[data-field="designation"]').inputValue(),'Armoire modifiée');
  await (await show('#database')).selectOption('HOUSE');assert.equal(await page.locator('#count').textContent(),'1');await (await show('#database')).selectOption('HOUSE_TEST');
  await click('#clear');const pdf=new jsPDF();pdf.text('CWG3024144L Storage Cabinet 29.1 x 23.5 x 144 cm $11.66',10,20);await page.locator('#pdf').setInputFiles({name:'fournisseur-test.pdf',mimeType:'application/pdf',buffer:Buffer.from(pdf.output('arraybuffer'))});await page.locator('#mappingDialog').waitFor({state:'visible'});await page.locator('#mappingAuto').click();await page.waitForFunction(()=>document.getElementById('count').textContent==='1');
  assert.equal(await page.locator('[data-field="ref"]').inputValue(),'CWG3024144L');assert.equal(await page.locator('[data-field="qty"]').inputValue(),'');assert.equal(await page.locator('[data-field="price"]').inputValue(),'11.66');
  await click('#validateAll');assert.equal(await page.locator('#validated').textContent(),'0');
  await page.locator('[data-field="qty"]').fill('2');await page.locator('[data-field="qty"]').press('Tab');await page.locator('[data-field="famille"]').fill('ARTUST');await page.locator('[data-field="famille"]').press('Tab');await click('#validateAll');assert.equal(await page.locator('#validated').textContent(),'1');
  await click('#sageConnect');await (await show('#sageSupplier')).selectOption('F001');await click('#sagePrepare');await page.locator('#sagePreview').waitFor({state:'visible'});assert.match(await page.locator('#sagePreviewTitle').textContent(),/HOUSE_TEST/);await page.locator('#sageConfirm').click();await page.waitForFunction(()=>document.getElementById('sageResult').textContent.includes('créé(s) et relu(s)'));assert.equal(nativeCreateCount,1);assert.equal(await page.locator('[data-field="houseRef"]').inputValue(),'100001');assert.equal(await page.locator('[data-field="designation"]').isDisabled(),true);
  // Étapes et bon de commande : catalogue déduit de la famille, article créé commandé avec la quantité et le prix USD de la proforma.
  assert.match(await page.locator('.catalogue-text').first().textContent(),/ART DE TABLE › USTENSILES/);assert.match(await page.locator('#steps [data-step="4"]').getAttribute('class'),/done/);
  await go(5);assert.match(await page.locator('#steps [data-step="5"]').getAttribute('class'),/current/);assert.equal(await page.locator('#bodyRows').isVisible(),false);
  await page.waitForFunction(()=>document.getElementById('orderRows').textContent.includes('100001'));assert.match(await page.locator('#orderRows').textContent(),/100001.*CWG3024144L.*Créé/);assert.equal(await page.locator('#orderTotal').textContent(),'23,32');
  await page.locator('#orderReference').fill('PI-2026-01');await page.waitForFunction(()=>!document.getElementById('orderPrepare').disabled);
  await page.locator('#orderPrepare').click();await page.locator('#orderPreview').waitFor({state:'visible'});assert.match(await page.locator('#orderPreviewInfo').textContent(),/NORMANDIE.*DALY.*1 ligne.*23,32 USD/);
  await page.locator('#orderConfirm').click();await page.waitForFunction(()=>document.getElementById('orderResult').textContent.includes('FIBC000410'));
  assert.equal(orderCount,1);assert.deepEqual(lastOrderBody.lines.map(l=>[l.articleRef,l.qty,l.price]),[['100001',2,11.66]]);assert.equal(lastOrderBody.depot,2);assert.equal(lastOrderBody.buyer,1);assert.equal(lastOrderBody.supplierCtNum,'F001');assert.equal(lastOrderBody.reference,'PI-2026-01');
  assert.match(await page.locator('#steps [data-step="5"]').getAttribute('class'),/done/);assert.equal(await page.locator('#orderPrepare').isDisabled(),true);
  // Historique : un bon de commande depuis une création précédente, même si le brouillon a déjà le sien.
  await page.locator('#orderSource option[value="hist-1"]').waitFor({state:'attached'});await page.locator('#orderSource').selectOption('hist-1');
  await page.waitForFunction(()=>document.getElementById('orderRows').textContent.includes('953070'));assert.match(await page.locator('#orderState').textContent(),/2 ligne.*Déjà commandé.*FIBC000399/);
  await page.waitForFunction(()=>!document.getElementById('orderPrepare').disabled);await page.locator('#orderPrepare').click();await page.locator('#orderPreview').waitFor({state:'visible'});await page.locator('#orderConfirm').click();
  await page.waitForFunction(()=>document.getElementById('orderResult').textContent.includes('FIBC000410')&&!document.getElementById('sageProgress').checkVisibility());
  assert.equal(orderCount,2);assert.equal(lastOrderBody.sourceId,'hist-1');assert.deepEqual(lastOrderBody.lines.map(l=>[l.articleRef,l.qty]),[['953070',5],['953071',3]]);
  await page.locator('#orderSource').selectOption('');await go(2);
  await page.reload();await page.locator('#workspace').waitFor({state:'visible'});await click('#sageReceipt');await page.waitForFunction(()=>document.getElementById('sageResult').textContent.includes('créé(s) et relu(s)'));assert.equal(nativeCreateCount,1);
  await (await show('#database')).selectOption('HOUSE');await page.locator('#loadDemo').click();await page.waitForFunction(()=>Number(document.getElementById('count').textContent)>10);
  // Le bon de commande HOUSE_TEST n’est jamais repris dans le brouillon HOUSE.
  assert.equal(await page.evaluate(()=>{const k=Object.keys(localStorage).find(k=>k.startsWith('house:article-creation:v1:')&&k.endsWith(':HOUSE'));return JSON.parse(localStorage.getItem(k)).lastOrder;}),null);
 await page.locator('#bodyRows tr').first().locator('[data-field="famille"]').fill('ARTUST');await page.locator('#bodyRows tr').first().locator('[data-field="famille"]').press('Tab');await page.locator('#bodyRows tr').first().locator('[data-action="validate"]').click();await click('#sageConnect');await (await show('#sageSupplier')).selectOption('F001');await click('#sagePrepare');await page.locator('#sagePreview').waitFor({state:'visible'});assert.equal(await page.locator('#sageConfirm').isDisabled(),true);await page.locator('#sageConfirmDatabase').fill('HOUSE');assert.equal(await page.locator('#sageConfirm').isDisabled(),false);await page.locator('#sageCancel').click();assert.equal(nativeCreateCount,1);await (await show('#database')).selectOption('HOUSE_TEST');
  // Mapping manuel CSV : en-tête reconnu, colonne désignation choisie à la main, numérotation +1 de la base.
  await click('#clear');await page.locator('#pdf').setInputFiles({name:'proforma.csv',mimeType:'text/csv',buffer:Buffer.from(['Ref;Libellé;Qté;Prix','ABC-12;Bureau chêne;3;10,5','ABC-13;Chaise;2;4',''].join('\n'),'utf8')});await page.locator('#mappingDialog').waitFor({state:'visible'});
  assert.match(await page.locator('#mappingCount').textContent(),/2 article/);await page.locator('[data-map="designation"]').selectOption('1');await page.locator('#mappingImport').click();await page.waitForFunction(()=>document.getElementById('count').textContent==='2');
  assert.equal(await page.locator('[data-field="ref"]').first().inputValue(),'ABC-12');assert.equal(await page.locator('[data-field="designation"]').first().inputValue(),'Bureau chêne');assert.equal(await page.locator('[data-field="price"]').first().inputValue(),'10.5');
  assert.deepEqual(await page.locator('[data-field="houseRef"]').evaluateAll(e=>e.map(i=>i.value)),['100001','100002']);
   await page.locator('[data-field="houseRef"]').first().fill('200');await page.locator('[data-field="houseRef"]').first().press('Tab');await click('#sageConnect');await page.waitForFunction(()=>document.querySelectorAll('[data-field="houseRef"]')[1]?.value==='100001');
  assert.deepEqual(await page.locator('[data-field="houseRef"]').evaluateAll(e=>e.map(i=>i.value)),['200','100001']);
  assert.ok(!(await page.content()).includes('HOUSE-0'));
  // Insertion à un endroit précis et déplacement (boutons et glisser-déposer) ; la numérotation suit l'ordre.
  const refs=()=>page.locator('[data-field="ref"]').evaluateAll(e=>e.map(i=>i.value)),codes=()=>page.locator('[data-field="houseRef"]').evaluateAll(e=>e.map(i=>i.value));
  await page.locator('#bodyRows tr').first().locator('[data-action="insert"]').click();assert.deepEqual(await refs(),['ABC-12','','ABC-13']);assert.deepEqual(await codes(),['200','100001','100002']);
  assert.equal(await page.evaluate(()=>document.activeElement.dataset.field),'ref');
  await page.locator('#bodyRows tr').nth(2).locator('[data-action="up"]').click();assert.deepEqual(await refs(),['ABC-12','ABC-13','']);assert.deepEqual(await codes(),['200','100001','100002']);
  await page.locator('#bodyRows tr').nth(1).locator('[data-action="down"]').click();assert.deepEqual(await refs(),['ABC-12','','ABC-13']);
  const dt=await page.evaluateHandle(()=>new DataTransfer()),grip=page.locator('#bodyRows tr').nth(2).locator('.grip'),first=page.locator('#bodyRows tr').first(),box=await first.boundingBox();await grip.dispatchEvent('dragstart',{dataTransfer:dt});await first.dispatchEvent('dragover',{dataTransfer:dt,clientX:box.x+20,clientY:box.y+3});await first.dispatchEvent('drop',{dataTransfer:dt,clientX:box.x+20,clientY:box.y+3});await grip.dispatchEvent('dragend',{dataTransfer:dt});assert.deepEqual(await refs(),['ABC-13','ABC-12','']);assert.deepEqual(await codes(),['100001','200','100002']);
  await page.reload();await page.locator('#workspace').waitFor({state:'visible'});assert.deepEqual(await refs(),['ABC-13','ABC-12','']);
  // Excel du brouillon sans validation, puis réimport : colonnes reconnues, contenu identique, lignes sans référence conservées.
  assert.equal(await page.locator('#validated').textContent(),'0');assert.equal(await page.locator('#xlsx').isDisabled(),true);
  await page.locator('[data-field="designation"]').nth(2).fill('Ligne insérée');await page.locator('[data-field="designation"]').nth(2).press('Tab');
  const draftWait=page.waitForEvent('download');await click('#xlsxDraft');const draftFile=await draftWait;assert.match(draftFile.suggestedFilename(),/HOUSE_TEST_brouillon\.xlsx$/);
  const draftPath=await draftFile.path(),draftBook=XLSX.read(await fs.readFile(draftPath));assert.equal(XLSX.utils.sheet_to_json(draftBook.Sheets['Brouillon']).length,3);
  await click('#clear');assert.equal(await page.locator('#count').textContent(),'0');
  await page.locator('#pdf').setInputFiles({name:'brouillon.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer:await fs.readFile(draftPath)});await page.locator('#mappingDialog').waitFor({state:'visible'});
  assert.match(await page.locator('#mappingInfo').textContent(),/Brouillon Excel du module reconnu/);assert.match(await page.locator('#mappingCount').textContent(),/3 article/);await page.locator('#mappingImport').click();
  assert.deepEqual(await refs(),['ABC-13','ABC-12','']);assert.deepEqual(await page.locator('[data-field="designation"]').evaluateAll(e=>e.map(i=>i.value)),['Chaise','Bureau chêne','Ligne insérée']);assert.equal(await page.locator('[data-field="price"]').first().inputValue(),'4');
  assert.deepEqual(await codes(),['100001','100002','100003']);
  await page.locator('#loadDemo').click();await page.waitForFunction(()=>Number(document.getElementById('count').textContent)>10);
  await fs.mkdir('tmp/articles-check',{recursive:true});await page.screenshot({path:'tmp/articles-check/desktop.png',fullPage:true});
  await page.setViewportSize({width:390,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await page.screenshot({path:'tmp/articles-check/mobile.png',fullPage:true});
  const denied=await browser.newPage();await denied.route('**/api/articles/me',r=>r.fulfill({status:403,contentType:'application/json',body:JSON.stringify({error:'Accès refusé'})}));await denied.goto(base+'/articles/');await denied.getByText('Accès refusé').waitFor();assert.equal(await denied.locator('#workspace').isVisible(),false);
  // Référence fournisseur déjà dans Sage : informations reprises, champs verrouillés, non envoyée à la création ; propositions de désignations.
  await click('#clear');await page.locator('#newArticle').click();await page.locator('#newArticle').click();
  await page.locator('[data-field="ref"]').first().fill('KD3330');await page.locator('[data-field="ref"]').first().press('Tab');
  await page.waitForFunction(()=>document.querySelector('[data-field="houseRef"]').value==='953051');
  assert.equal(await page.locator('[data-field="designation"]').first().inputValue(),'PLANCHE A DECOUPER M8');assert.equal(await page.locator('[data-field="famille"]').first().inputValue(),'ARTUST');assert.equal(await page.locator('[data-field="designation"]').first().isDisabled(),true);
  assert.match(await page.locator('#bodyRows tr').first().textContent(),/Déjà dans Sage · 953051.*CMP PARIS/);assert.equal(await page.locator('[data-field="houseRef"]').nth(1).inputValue(),'100001');
  await page.locator('[data-field="ref"]').nth(1).fill('NEW-77');await page.locator('[data-field="ref"]').nth(1).press('Tab');await page.locator('[data-field="designation"]').nth(1).fill('etagere metal');await page.locator('[data-field="designation"]').nth(1).press('Tab');
  await page.locator('#bodyRows tr').nth(1).locator('[data-action="suggest"]').click();await page.locator('.suggestions button').first().waitFor();
  assert.equal(await page.locator('#bodyRows tr').first().locator('[data-action="suggest"]').count(),0);
  await page.locator('.suggestions button',{hasText:'ETAGERE METAL 5 NIVEAUX'}).click();assert.equal(await page.locator('[data-field="designation"]').nth(1).inputValue(),'ETAGERE METAL 5 NIVEAUX');assert.equal(await page.locator('.suggestions').count(),0);
  // Informations libres dans le mapping et rapprochement avec le total de la proforma.
  await click('#clear');
  await page.locator('#pdf').setInputFiles({name:'proforma-libres.csv',mimeType:'text/csv',buffer:Buffer.from(['Item No.;Description;PCS/CTN;CTNS;CBM;Colour;Qty;Unit Price','ZX-10;Desk;6;2;0,125;White;12;10.5','ZX-11;Side Table;4;1;0,08;Black;4;20','; TOTAL USD;;;;;;206'].join('\n'),'utf8')});
  await page.locator('#mappingDialog').waitFor({state:'visible'});assert.match(await page.locator('.mapping-group').textContent(),/Informations libres/);
  assert.equal(await page.locator('[data-map="libre_cbm"]').inputValue(),'4');assert.equal(await page.locator('[data-map="libre_coloris"]').inputValue(),'5');
  assert.match(await page.locator('#mappingTotal').textContent(),/206,00 USD.*16 pièce.*total du document : 206,00 USD.*égal/);
  await page.locator('#mappingImport').click();await page.waitForFunction(()=>document.getElementById('count').textContent==='2');
  assert.equal(await page.locator('[data-field="libre_cbm"]').first().inputValue(),'0.125');assert.equal(await page.locator('[data-field="libre_coloris"]').nth(1).inputValue(),'Black');
  assert.equal(await page.locator('#proformaTotal').inputValue(),'206');assert.match(await page.locator('#totalGap').textContent(),/Égal/);
   await setField('qty',0,'11');await page.waitForFunction(()=>/Écart -10,50 USD/.test(document.getElementById('totalGap').textContent));
  // Famille proposée d'après la désignation : BUREAU → MEUBUR, appliquée d'un clic.
  await page.locator('[data-field="designation"]').first().fill('Bureau chêne');await page.locator('[data-field="designation"]').first().press('Tab');
  await page.locator('[data-action="pick-family"]').first().waitFor();assert.match(await page.locator('.suggestions.families').first().textContent(),/MEUBUR.*MEUBLE BUREAU · 85 %/);
  await page.locator('[data-action="pick-family"][data-value="MEUBUR"]').click();assert.equal(await page.locator('[data-field="famille"]').first().inputValue(),'MEUBUR');assert.equal(await page.locator('.suggestions.families').count(),0);
  await page.locator('#showLibres').uncheck();assert.equal(await page.locator('[data-field="libre_cbm"]').first().isVisible(),false);await page.locator('#showLibres').check();
  // Proforma GDX : total sans libellé sous la colonne AMOUNT USD et rapprochement ligne à ligne (quantité 0 passée à 30 = +462).
  await page.locator('#statusFilter').selectOption('all');await page.locator('#search').fill('');await click('#clear');
  await page.locator('#pdf').setInputFiles({name:'gdx.csv',mimeType:'text/csv',buffer:Buffer.from(['REMARKS: 1. FOB XIAMEN PRICE FOR FCL, if total order quantity less than 1x40HQ the price will be re-check;;;;','Factory Code No.;Title;Order qty;UNIT PRICE;AMOUNT USD','CWG3024144L;Storage Cabinet;30;11.66;349.8','J-CWG3430146;Storage Cabinet;0;15.4;0',';;;;349.8'].join(String.fromCharCode(10)),'utf8')});
  await page.locator('#mappingDialog').waitFor({state:'visible'});assert.equal(await page.locator('[data-map="amount"]').inputValue(),'4');
  assert.match(await page.locator('#mappingTotal').textContent(),/349,80 USD.*total du document : 349,80 USD.*égal/);
  await page.locator('#mappingImport').click();await page.waitForFunction(()=>document.getElementById('count').textContent==='2');
  assert.equal(await page.locator('#proformaTotal').inputValue(),'349.8');assert.equal(await page.locator('#lineGaps').isVisible(),false);
   await setField('qty',1,'30');
  assert.match(await page.locator('#totalGap').textContent(),/Écart \+462,00 USD/);assert.match(await page.locator('#lineGaps').textContent(),/1 ligne.*J-CWG3430146 \(\+462,00\)/);
  assert.match(await page.locator('.amount-gap').textContent(),/Proforma 0,00 · écart \+462,00/);
  await page.locator('#showGaps').click();assert.equal(await page.locator('#bodyRows tr').count(),1);assert.equal(await page.locator('#statusFilter').inputValue(),'amount');
  // Jauge Sage : pourcentage réel lu sur /progress, libellé de l’étape et durée, masquée en fin d’opération.
  await page.evaluate(async()=>{const {startProgress}=await import('/articles/progress-ui.js');window.stopGauge=startProgress('Création réelle dans HOUSE_TEST','HOUSE_TEST');});
  await page.waitForFunction(()=>document.querySelector('#sageProgress .gauge')?.getAttribute('aria-valuenow')==='60');
  assert.match(await page.locator('#sageProgress').textContent(),/Création réelle dans HOUSE_TEST.*60 %.*Création de l’article 3\/5/);await page.waitForTimeout(800);await page.screenshot({path:'tmp/articles-check/gauge.png'});
  await page.evaluate(()=>window.stopGauge());assert.equal(await page.locator('#sageProgress').isVisible(),false);
  assert.deepEqual(errors,[]);console.log('PASS : PDF réel, Excel, CSV, validations, brouillons isolés HOUSE/HOUSE_TEST, rechargement, mobile et refus d’accès.');
}finally{await browser?.close();await new Promise(r=>server.close(r));}
