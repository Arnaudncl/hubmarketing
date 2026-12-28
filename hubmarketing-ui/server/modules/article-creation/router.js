import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
export const DATABASES=['HOUSE_TEST','HOUSE'];
import {canAccessApp} from '../campaigns/applications.js';
export function articleIdentity(identify,req,res){
  const {who,status,code,error}=identify(req);res.set('Cache-Control','no-store');
  if(status||!who){res.status(status||401).json({code:code||'LOGIN_REQUIRED',error:error||'Connexion requise.'});return null;}
  if(!canAccessApp(who,'articles')){res.status(403).json({code:'ARTICLES_FORBIDDEN',error:'Accès Création d’articles non autorisé pour ce compte.'});return null;}
  return who;
}
const RIGHTS=['articles.prepare','articles.create','articles.order.prepare','articles.order.create'];
const hasRight=(who,right)=>!!(who.permissions?.has?.('admin')||who.permissions?.has?.(right));
const text=v=>String(v??'').trim();
function database(value){const db=text(value).toUpperCase();if(!DATABASES.includes(db))throw new Error('Base non autorisée.');return db;}
function mappedRows(raw){
  if(!Array.isArray(raw)||raw.length<1||raw.length>200)throw new Error('Sélectionnez entre 1 et 200 articles validés.');
  const refs=new Set(),ids=new Set();
  return raw.map(row=>{const ref=text(row.ref).toUpperCase(),id=text(row.id);if(!id||ids.has(id)||!ref||refs.has(ref))throw new Error('Identifiant ou référence fournisseur vide ou en double.');ids.add(id);refs.add(ref);
    if(!text(row.designation)||!text(row.famille)||row.qty===''||row.price===''||!Number.isFinite(Number(row.qty))||Number(row.qty)<=0||!Number.isFinite(Number(row.price))||Number(row.price)<0)throw new Error('Chaque article doit avoir une désignation, une famille, une quantité positive et un prix valide.');
    if(row.sageCreated)throw new Error('Un article déjà créé ne peut pas être renvoyé.');
    if(ref.length>18)throw new Error('Référence fournisseur : 18 caractères maximum.');
    if(text(row.designation).length>DESIGNATION_MAX)throw new Error('Désignation : 69 caractères maximum.');
    if(row.sageExisting)throw new Error('Un article déjà présent dans Sage ne peut pas être recréé.');
    const articleRef=text(row.houseRef).toUpperCase();if(articleRef.length>18)throw new Error('Référence article : 18 caractères maximum.');
    // Catalogue (intitulés du niveau 1 au plus fin), facultatif. La fiche est toujours créée en « PV TTC », sans prix saisi.
    const catalogue=(Array.isArray(row.catalogue)?row.catalogue:[]).map(text).filter(Boolean);if(catalogue.length>4||catalogue.some(c=>c.length>35))throw new Error('Catalogue invalide.');
    return {id,supplierRef:ref,designation:text(row.designation),familyCode:text(row.famille).toUpperCase(),barcode:text(row.barcode),priceDev:Number(row.price),quantity:Number(row.qty),articleRef,infosLibres:infosLibres(row),catalogue};
  });
}
export function mergePrepared(lines,prepared){return lines.map((l,i)=>({...l,articleRef:text(prepared[i].articleRef),isNew:!!prepared[i].isNew,conflict:text(prepared[i].conflict)}));}
// Informations libres de la fiche article transmises au pont (noms Sage exacts, « NB COLIS » avec espace finale).
// Liste fermée : stocks Normandie et Magenta exclus. CBM numérique, les autres en texte.
export const ARTICLE_LIBRES=[
  {key:'libre_douane',sage:'DOUANE',max:10},{key:'libre_taxe',sage:'TAXE',max:10},{key:'libre_uniteColis',sage:'UNITE PAR COLIS',max:10},
  {key:'libre_nbColis',sage:'NB COLIS ',max:69},{key:'libre_cbm',sage:'CBM',number:true},{key:'libre_longueur',sage:'Longueur',max:69},
  {key:'libre_profondeur',sage:'Profondeur Largeur',max:69},{key:'libre_hauteur',sage:'Hauteur',max:69},{key:'libre_montage',sage:'Temps de montage',max:69},
  {key:'libre_coloris',sage:'Coloris',max:69},
];
function infosLibres(row){
  const out={};
  for(const l of ARTICLE_LIBRES){
    const v=text(row[l.key]);if(!v)continue;
    if(l.number){const n=Number(v.replace(/\s/g,'').replace(',','.'));if(!Number.isFinite(n)||n<0)throw new Error(l.sage.trim()+' : nombre positif attendu.');out[l.sage]=String(n);}
    else{if(v.length>l.max)throw new Error(l.sage.trim()+' : '+l.max+' caractères maximum.');out[l.sage]=v;}
  }
  return out;
}
// Désignations Sage : majuscules sans accents, 69 caractères maximum (AR_Design), comme le catalogue existant.
export const DESIGNATION_MAX=69;
export function normalizeDesignation(value){return text(value).replace(/Œ/gi,'OE').replace(/Æ/gi,'AE').normalize('NFD').replace(/[̀-ͯ]/g,'').replace(/[’‘`´]/g,"'").replace(/[“”«»]/g,'"').toUpperCase().replace(/\s+/g,' ').trim().slice(0,DESIGNATION_MAX).trim();}
const SUGGEST_PROMPT=['Tu nommes des articles pour le catalogue Sage 100 de House Store, magasin de maison et décoration en Nouvelle-Calédonie.',
  'Pour chaque article, propose 3 désignations françaises différentes, en MAJUSCULES, sans accents, 69 caractères maximum.',
  'Reprends le style des exemples de la base : type de produit en premier, puis caractéristiques utiles (matière, couleur, usage), puis dimensions au format 60X40X75CM.',
  'Ne recopie pas les codes fournisseurs, n’invente ni marque ni caractéristique absente des informations fournies, n’ajoute pas de multiple de colisage (M12…) s’il n’est pas fourni.',
  'Réponds uniquement par un objet JSON : {"<id>":["DESIGNATION 1","DESIGNATION 2","DESIGNATION 3"]}.'].join(' ');
// Familles proposées d'après le catalogue : pour chaque mot de la désignation, familles des articles qui le contiennent.
// Le premier mot (type de produit : BUREAU, ETAGERE…) pèse triple ; un article qui commence par ce mot compte double.
const STOP_WORDS=new Set(['DE','DU','DES','LA','LE','LES','ET','EN','AU','AUX','POUR','AVEC','SANS','PAR','SUR','UNE','UN','CM','MM','MM','LOT','SET']);
export function designationWords(designation){return normalizeDesignation(designation).split(/[^A-Z]+/).filter(w=>w.length>=3&&!STOP_WORDS.has(w)).slice(0,4);}
export function familyScores(lines,stats,labels={}){
  const byWord=new Map();for(const s of stats){(byWord.get(s.word)||byWord.set(s.word,[]).get(s.word)).push(s);}
  const out={};
  for(const l of lines){
    const scores=new Map();
    designationWords(l.designation).forEach((w,i)=>{for(const s of byWord.get(w)||[]){const code=text(s.familyCode).toUpperCase();if(!code)continue;scores.set(code,(scores.get(code)||0)+(Number(s.n)+Number(s.starts||0))*(i===0?3:1));}});
    const total=[...scores.values()].reduce((a,b)=>a+b,0);
    out[l.id]=[...scores].sort((a,b)=>b[1]-a[1]).slice(0,3).map(([code,score])=>({code,label:labels[code]||'',share:Math.round(score/total*100)}));
  }
  return out;
}
export function parseSuggestions(answer,ids){
  const raw=String(answer||'').replace(/```(?:json)?/gi,''),start=raw.indexOf('{'),end=raw.lastIndexOf('}');
  let data;try{data=JSON.parse(raw.slice(start,end+1));}catch{throw Object.assign(new Error('Réponse de l’assistant illisible. Réessayez.'),{status:502});}
  const out={};for(const id of ids){const list=Array.isArray(data?.[id])?data[id]:[];out[id]=[...new Set(list.map(normalizeDesignation).filter(s=>s.length>2))].slice(0,3);}
  return out;
}
export function createArticlePreparationRouter({identify,dataDir,nativeClient,sage,suggest,log=()=>{}}){
  const router=express.Router(),active=new Map(),progress=new Map();
  // Avancement de la dernière opération Sage du compte sur la base (jauge du navigateur, lue par /progress).
  const call=async(input,who)=>{
    if(!nativeClient)throw new Error('Adaptateur Sage natif non configuré.');
    const key=who&&who.username+'|'+input.database,startedAt=Date.now();
    if(key)progress.set(key,{operation:input.operation,percent:0,label:'Démarrage du pont Sage…',startedAt});
    try{const out=await nativeClient(input,{onProgress:p=>{const current=key&&progress.get(key);if(current?.startedAt===startedAt&&p.percent>=current.percent)progress.set(key,{operation:input.operation,startedAt,percent:p.percent,label:p.label});}});if(out.database&&out.database!==input.database)throw new Error('Base retournée par Sage incorrecte.');return out;}
    finally{if(key&&progress.get(key)?.startedAt===startedAt)progress.delete(key);}
  };
  const root=dataDir&&path.join(dataDir,'requests');
  const write=entry=>{if(!root)throw new Error('Stockage des demandes Sage indisponible.');fs.mkdirSync(root,{recursive:true});const file=path.join(root,entry.id+'.json');fs.writeFileSync(file+'.tmp',JSON.stringify(entry));fs.renameSync(file+'.tmp',file);};
  const read=(id,who)=>{if(!/^[0-9a-f-]{36}$/i.test(text(id))||!root)throw Object.assign(new Error('Demande introuvable.'),{status:404});const file=path.join(root,id+'.json');let entry;try{entry=JSON.parse(fs.readFileSync(file,'utf8'));}catch{throw Object.assign(new Error('Demande introuvable.'),{status:404});}if(entry.owner!==who.username)throw Object.assign(new Error('Demande non autorisée pour ce compte.'),{status:403});return entry;};
  const route=(handler,right='')=>async(req,res)=>{const who=articleIdentity(identify,req,res);if(!who)return;if(right&&!hasRight(who,right))return res.status(403).json({ok:false,code:'RIGHT_FORBIDDEN',error:'Votre rôle ne permet pas cette action. Demandez le droit à l’administrateur.'});try{if(req.method==='POST'&&req.headers.origin&&new URL(req.headers.origin).host!==req.headers.host)throw Object.assign(new Error('Origine de la demande non autorisée.'),{status:403});await handler(req,res,who);}catch(e){res.status(e.status||e.statusCode||400).json({ok:false,error:e.message,uncertain:!!e.uncertain});}};
  router.get('/progress',route(async(req,res,who)=>{const db=database(req.query.database);res.json({ok:true,database:db,progress:progress.get(who.username+'|'+db)||null});}));
  router.get('/me',route(async(_req,res,who)=>res.json({username:who.username,displayName:who.displayName||'',databases:DATABASES,defaultDatabase:'HOUSE_TEST',mode:nativeClient?'native':'preparation',rights:RIGHTS.filter(r=>hasRight(who,r))})));
  // Lectures SQL de la base choisie : prochaine référence, références fournisseurs déjà connues, propositions de désignations.
  const sql=()=>{if(!sage)throw Object.assign(new Error('Lecture Sage indisponible sur ce serveur.'),{status:503});return sage;};
  router.get('/next-ref',route(async(req,res)=>{const db=database(req.query.database);res.json({ok:true,database:db,nextArRef:String(await sql().nextRef(db))});}));
  router.post('/lookup',route(async(req,res)=>{
    const db=database(req.body.database),refs=[...new Set((Array.isArray(req.body.refs)?req.body.refs:[]).map(r=>text(r).toUpperCase()).filter(r=>r&&r.length<=64))];
    if(!refs.length||refs.length>500)throw new Error('Entre 1 et 500 références fournisseurs.');
    const matches={};for(const row of await sql().lookup(db,refs))(matches[text(row.supplierRef).toUpperCase()]||=[]).push({...Object.fromEntries(Object.entries(row).filter(([k])=>!k.startsWith('libre_'))),principal:!!row.principal,dormant:!!row.dormant,priceDev:row.priceDev==null?null:Number(row.priceDev),
      // Informations libres de l'article existant : CBM numérique (0 = non renseigné), textes rognés.
      salePrice:row.salePrice==null?null:Number(row.salePrice),salePriceTtc:!!row.salePriceTtc,catalogue:[row.catalogue1,row.catalogue2].map(text).filter(Boolean),
      libres:Object.fromEntries(ARTICLE_LIBRES.map(l=>[l.key,l.number?(Number(row[l.key])?String(Number(row[l.key])):''):text(row[l.key])]))});
    res.json({ok:true,database:db,checked:refs.length,matches});
  }));
  router.post('/suggest-families',route(async(req,res)=>{
    const db=database(req.body.database);
    const lines=(Array.isArray(req.body.lines)?req.body.lines:[]).slice(0,200).map(l=>({id:text(l.id).slice(0,40),designation:text(l.designation).slice(0,120)})).filter(l=>l.id&&designationWords(l.designation).length);
    if(!lines.length)return res.json({ok:true,database:db,suggestions:{}});
    const words=[...new Set(lines.flatMap(l=>designationWords(l.designation)))].slice(0,120);
    const {stats,labels}=await sql().familyStats(db,words);
    res.json({ok:true,database:db,suggestions:familyScores(lines,stats,labels)});
  }));
  router.post('/family-catalogues',route(async(req,res)=>{
    const db=database(req.body.database),families=[...new Set((Array.isArray(req.body.families)?req.body.families:[]).map(f=>text(f).toUpperCase()).filter(f=>f&&f.length<=20))].slice(0,60);
    const rows=families.length?await sql().familyCatalogues(db,families):[];
    res.json({ok:true,database:db,catalogues:Object.fromEntries(rows.map(r=>[text(r.familyCode).toUpperCase(),{path:[r.catalogue1,r.catalogue2].map(text).filter(Boolean),share:Math.round(Number(r.n)/Number(r.total)*100)}]))});
  }));
  // Historique des créations du compte dans la base : articles créés et relus, avec les bons de commande déjà passés depuis chacune.
  const entries=(who,db)=>root&&fs.existsSync(root)?fs.readdirSync(root).filter(f=>f.endsWith('.json')).flatMap(f=>{try{const e=JSON.parse(fs.readFileSync(path.join(root,f),'utf8'));return e.owner===who.username&&e.database===db?[e]:[];}catch{return [];}}):[];
  const createdLines=entry=>{const byId=new Map(entry.lines.map(l=>[l.id,l]));return (entry.result?.lines||[]).filter(l=>l.verified&&byId.has(l.id)).map(l=>{const src=byId.get(l.id);return {id:l.id,articleRef:text(l.articleRef),ref:text(src.supplierRef),designation:text(l.designation||src.designation),qty:Number(src.quantity)||0,price:Number(src.priceDev)||0,status:'Créé'};});};
  router.get('/history',route(async(req,res,who)=>{
    const db=database(req.query.database),all=entries(who,db),orders=all.filter(e=>e.kind==='order'&&e.sourceId&&e.result?.piece);
    const history=all.filter(e=>e.kind!=='order'&&createdLines(e).length).sort((a,b)=>String(b.createdAt).localeCompare(String(a.createdAt))).slice(0,20).map(e=>{const lines=createdLines(e);return {id:e.id,createdAt:e.createdAt,supplierCtNum:e.supplierCtNum,count:lines.length,total:Math.round(lines.reduce((s,l)=>s+l.qty*l.price,0)*100)/100,orders:orders.filter(o=>o.sourceId===e.id).map(o=>({piece:o.result.piece,orderId:o.id,createdAt:o.createdAt}))};});
    res.json({ok:true,database:db,history});
  }));
  router.get('/history/:id',route(async(req,res,who)=>{const entry=read(req.params.id,who);if(entry.kind==='order')throw Object.assign(new Error('Demande introuvable.'),{status:404});res.json({ok:true,id:entry.id,database:entry.database,supplierCtNum:entry.supplierCtNum,createdAt:entry.createdAt,lines:createdLines(entry)});}));
  router.get('/order-options',route(async(req,res)=>{const db=database(req.query.database);res.json({ok:true,database:db,...await sql().orderOptions(db)});}));
  // Bon de commande d'achat : prévisualisation conservée côté serveur (10 min), confirmation de la base, reçu, aucun renvoi automatique.
  router.post('/order/prepare',route(async(req,res,who)=>{
    const db=database(req.body.database),supplierCtNum=text(req.body.supplierCtNum).toUpperCase(),reference=text(req.body.reference);
    if(!supplierCtNum)throw new Error('Choisissez le fournisseur du bon de commande.');if(reference.length>17)throw new Error('Référence du bon : 17 caractères maximum.');
    const opts=await sql().orderOptions(db),depot=opts.depots.find(d=>Number(d.no)===Number(req.body.depot)),buyer=opts.buyers.find(b=>Number(b.no)===Number(req.body.buyer));
    if(!depot||!buyer)throw new Error('Choisissez le dépôt et l’acheteur.');
    const raw=Array.isArray(req.body.lines)?req.body.lines:[];if(raw.length<1||raw.length>500)throw new Error('Entre 1 et 500 lignes de commande.');
    const lines=raw.map(l=>({articleRef:text(l.articleRef).toUpperCase(),quantity:Number(l.qty),priceDev:Number(l.price),designation:text(l.designation),supplierRef:text(l.ref).toUpperCase()}));
    if(lines.some(l=>!l.articleRef||!(l.quantity>0)||!Number.isFinite(l.priceDev)||l.priceDev<0))throw new Error('Chaque ligne doit avoir une référence Sage, une quantité positive et un prix valide.');
    if(new Set(lines.map(l=>l.articleRef)).size!==lines.length)throw new Error('Article en double dans le bon de commande.');
    // Bon issu de l'historique : la création d'origine doit appartenir au compte et à la même base.
    const sourceId=text(req.body.sourceId);if(sourceId){const source=read(sourceId,who);if(source.kind==='order'||source.database!==db)throw new Error('Création d’origine introuvable dans cette base.');}
    const entry={id:randomUUID(),kind:'order',owner:who.username,database:db,supplierCtNum,deviseCode:'USD',reference,depot,buyer,createdAt:new Date().toISOString(),state:'prepared',lines,...(sourceId?{sourceId}:{})};write(entry);
    res.json({ok:true,orderId:entry.id,database:db,supplierCtNum,reference,depot,buyer,lines,total:Math.round(lines.reduce((s,l)=>s+l.quantity*l.priceDev,0)*100)/100});
  },'articles.order.prepare'));
  // Consultation d'un bon de commande : résultat conservé ou reçu du pont ; n'envoie jamais rien à Sage.
  router.get('/order/:id',route(async(req,res,who)=>{
    const entry=read(req.params.id,who);if(entry.kind!=='order')throw Object.assign(new Error('Demande introuvable.'),{status:404});
    if(entry.result)return res.json(entry.result);
    if(entry.state==='prepared')return res.json({ok:true,state:'prepared',database:entry.database,orderId:entry.id});
    const receipt=await call({operation:'receipt-order',database:entry.database,requestId:entry.id});receipt.orderId=entry.id;
    if(receipt.ok&&receipt.state==='completed'){entry.result=receipt;entry.state='completed';write(entry);}
    res.json(receipt);
  }));
  router.post('/order/execute',route(async(req,res,who)=>{
    const entry=read(req.body.orderId,who);if(entry.kind!=='order')throw Object.assign(new Error('Demande introuvable.'),{status:404});
    if(text(req.body.confirmDatabase)!==entry.database)throw new Error('La confirmation doit correspondre exactement à la base affichée.');
    if(entry.result)return res.json(entry.result);
    if(entry.state==='prepared'&&Date.now()-Date.parse(entry.createdAt)>10*60*1000)throw new Error('Prévisualisation expirée. Recommencez la préparation du bon de commande.');
    const run=async()=>{
      if(entry.state!=='prepared'){const receipt=await call({operation:'receipt-order',database:entry.database,requestId:entry.id});return receipt.notFound?{ok:false,uncertain:true,database:entry.database,orderId:entry.id,error:'Envoi précédent à vérifier dans Sage. Aucun nouvel envoi automatique.'}:receipt;}
      entry.state='sending';write(entry);
      try{
        const result=await call({operation:'order',database:entry.database,requestId:entry.id,supplierCtNum:entry.supplierCtNum,deviseCode:entry.deviseCode,order:{depotIntitule:entry.depot.label,collaborateurNom:entry.buyer.nom,collaborateurPrenom:entry.buyer.prenom,reference:entry.reference,lines:entry.lines.map(({articleRef,quantity,priceDev})=>({articleRef,quantity,priceDev}))}},who);
        // Relecture SQL indépendante : type 12, fournisseur, nombre de lignes et quantité totale.
        if(result.ok&&result.piece&&sage){const check=await sage.orderCheck(entry.database,result.piece);result.check=check;result.verified=!!check&&Number(check.doType)===12&&check.supplierCtNum===entry.supplierCtNum&&Number(check.lines)===entry.lines.length&&Math.abs(Number(check.quantity)-entry.lines.reduce((s,l)=>s+l.quantity,0))<1e-6;}
        result.orderId=entry.id;entry.result=result;entry.state=result.ok?'completed':result.uncertain?'uncertain':'failed';write(entry);
        log({user:who.displayName||who.username,action:`Bon de commande ${entry.database} ${result.piece||''} : ${entry.lines.length} ligne(s), état ${entry.state}`,requestId:entry.id});
        return result;
      }catch(e){entry.state='uncertain';write(entry);throw Object.assign(e,{uncertain:true});}
    };
    if(!active.has(entry.id))active.set(entry.id,run().finally(()=>active.delete(entry.id)));
    const result=await active.get(entry.id);res.status(result.ok?200:result.uncertain?409:400).json(result);
  },'articles.order.create'));
  router.post('/suggest',route(async(req,res)=>{
    const db=database(req.body.database);
    const lines=(Array.isArray(req.body.lines)?req.body.lines:[]).slice(0,60).map(l=>({id:text(l.id).slice(0,40),fournisseur:text(l.original).slice(0,200),actuelle:text(l.designation).slice(0,120),dimensions:text(l.dimensions).slice(0,60),matiere:text(l.matiere).slice(0,60),famille:text(l.famille).toUpperCase().slice(0,20)})).filter(l=>l.id&&(l.fournisseur||l.actuelle));
    if(!lines.length)throw new Error('Renseignez la désignation fournisseur ou une désignation de départ.');
    if(!suggest)throw Object.assign(new Error('Assistant IA non configuré sur le serveur.'),{status:503});
    let exemples=[];try{if(sage)exemples=await sage.examples(db,[...new Set(lines.map(l=>l.famille).filter(Boolean))]);}catch{/* propositions sans exemples */}
    const answer=await suggest({system:SUGGEST_PROMPT,user:JSON.stringify({exemples:exemples.map(e=>e.designation),articles:lines})});
    res.json({ok:true,database:db,source:'ia',suggestions:parseSuggestions(answer,lines.map(l=>l.id))});
  }));
  router.get('/bootstrap',route(async(req,res,who)=>{const db=database(req.query.database);const out=await call({operation:'bootstrap',database:db},who);res.status(out.ok?200:503).json(out);}));
  router.post('/prepare',route(async(req,res,who)=>{
    const db=database(req.body.database),supplierCtNum=text(req.body.supplierCtNum).toUpperCase(),deviseCode=text(req.body.deviseCode).toUpperCase();
    if(!supplierCtNum||!deviseCode)throw new Error('Choisissez le fournisseur et la devise Sage.');
    if(deviseCode!=='USD')throw new Error('Ce module enregistre les tarifs fournisseurs en USD.');
    const lines=mappedRows(req.body.rows);
    if(root&&fs.existsSync(root))for(const file of fs.readdirSync(root).filter(f=>f.endsWith('.json'))){
      const previous=JSON.parse(fs.readFileSync(path.join(root,file),'utf8'));
      if(previous.database===db&&previous.supplierCtNum===supplierCtNum&&['sending','uncertain'].includes(previous.state)&&previous.lines.some(l=>lines.some(next=>next.supplierRef.toUpperCase()===l.supplierRef.toUpperCase())))throw Object.assign(new Error('Une demande précédente sur ces références doit être vérifiée dans Sage avant une nouvelle création.'),{status:409});
    }
    const result=await call({operation:'prepare',database:db,supplierCtNum,deviseCode,lines},who);
    if(!result.ok)return res.status(400).json(result);
    if(!Array.isArray(result.lines)||result.lines.length!==lines.length||result.lines.some((l,i)=>l.id!==lines[i].id))throw new Error('Prévisualisation Sage incohérente.');
    // Le pont ne renvoie que la référence attribuée et les contrôles : le reste de la ligne (informations libres, PV TTC, catalogue) vient du serveur.
    const preview={id:randomUUID(),owner:who.username,database:db,supplierCtNum,deviseCode,createdAt:new Date().toISOString(),state:'prepared',lines:mergePrepared(lines,result.lines)};write(preview);
    res.json({ok:true,previewId:preview.id,database:db,supplierCtNum,deviseCode,lines:preview.lines,expiresAt:new Date(Date.now()+10*60*1000).toISOString()});
  },'articles.prepare'));
  router.post('/execute',route(async(req,res,who)=>{
    const entry=read(req.body.previewId,who);
    if(text(req.body.confirmDatabase)!==entry.database)throw new Error('La confirmation doit correspondre exactement à la base affichée.');
    if(entry.result)return res.json(entry.result);
    if(entry.state==='prepared'&&Date.now()-Date.parse(entry.createdAt)>10*60*1000)throw new Error('Prévisualisation expirée. Recommencez la préparation.');
    if(entry.lines.some(l=>!l.isNew||l.conflict))throw new Error('Des références ou codes-barres existent déjà : retirez ces lignes et recommencez la préparation.');
    const execute=async()=>{
      if(entry.state!=='prepared'){
        const receipt=await call({operation:'receipt',database:entry.database,requestId:entry.id});
        if(receipt.notFound)return {ok:false,uncertain:true,database:entry.database,requestId:entry.id,error:'Envoi précédent à vérifier dans Sage. Aucun nouvel envoi automatique.'};
        return receipt;
      }
      entry.state='sending';write(entry);
      try{const result=await call({operation:'execute',database:entry.database,requestId:entry.id,supplierCtNum:entry.supplierCtNum,deviseCode:entry.deviseCode,lines:entry.lines},who);entry.result=result;entry.state=result.ok?'completed':result.uncertain?'uncertain':'failed';write(entry);log({user:who.displayName||who.username,action:`Création articles ${entry.database} : ${result.lines?.filter(l=>l.verified).length||0} relus, état ${entry.state}`,requestId:entry.id});return result;}
      catch(e){entry.state='uncertain';write(entry);throw Object.assign(e,{uncertain:true});}
    };
    if(!active.has(entry.id))active.set(entry.id,execute().finally(()=>active.delete(entry.id)));
    const result=await active.get(entry.id);res.status(result.ok?200:result.uncertain?409:400).json(result);
  },'articles.create'));
  router.get('/requests/:id',route(async(req,res,who)=>{const entry=read(req.params.id,who);if(entry.result)return res.json(entry.result);if(entry.state==='prepared')return res.json({ok:true,state:'prepared',database:entry.database,requestId:entry.id});const receipt=await call({operation:'receipt',database:entry.database,requestId:entry.id});if(receipt.ok&&receipt.state==='completed'){entry.result=receipt;entry.state='completed';write(entry);}res.json(receipt);}));
  router.post('/self-test',route(async(req,res,who)=>{
    const ip=String(req.socket.remoteAddress||'').replace(/^::ffff:/,'');
    if(!['127.0.0.1','::1'].includes(ip)||req.headers['x-forwarded-for']||!who.permissions?.has?.('admin'))return res.status(403).json({ok:false,error:'Test réservé au serveur local administrateur.'});
    const db='HOUSE_TEST',boot=await call({operation:'bootstrap',database:db});if(!boot.ok)throw new Error(boot.error||'Connexion de test impossible.');
    const id=randomUUID(),supplierCtNum=boot.fournisseurs?.[0]?.code,familyCode=boot.familles?.[0]?.code,deviseCode=boot.devises?.find(d=>d.code==='USD')?.code;
    if(!supplierCtNum||!familyCode||!deviseCode)throw new Error('Fournisseur, famille ou devise USD indisponible dans HOUSE_TEST.');
    // Référence demandée = prochaine + 1 (un numéro sauté) : prouve que le pont conserve la référence du brouillon.
    const requestedRef=String(Number(boot.nextArRef)+1);
    const cat=sage?(await sage.familyCatalogues(db,[familyCode]))[0]:null,catalogue=cat?[cat.catalogue1,cat.catalogue2].filter(Boolean):[];
    const libres={'DOUANE':'94036090','NB COLIS ':'2','CBM':'0.125','Coloris':'TEST BLANC'};
    const input={database:db,supplierCtNum,deviseCode,lines:[{id:'integration-test',supplierRef:'HI-TEST-'+id.replaceAll('-','').slice(0,8).toUpperCase(),designation:'TEST MODULE ARTICLES Étagère – '+id.slice(0,8),familyCode,barcode:'',quantity:1,priceDev:13.37,articleRef:requestedRef,infosLibres:libres,catalogue}]};
    const prepared=await call({...input,operation:'prepare'});if(!prepared.ok||prepared.lines.some(l=>!l.isNew))throw new Error(prepared.error||'Préparation de test refusée.');
    if(prepared.lines[0].articleRef!==requestedRef)throw new Error('Référence demandée '+requestedRef+' non conservée par le pont : '+prepared.lines[0].articleRef);
    const payload={...input,operation:'execute',requestId:id,lines:mergePrepared(input.lines,prepared.lines)};
    const result=await call(payload);let verification,replay,cleanup,stored=null,order=null,orderCheck=null,orderCleanup=null;const orderId=randomUUID();
    try{
      if(!result.ok||result.lines?.length!==1||!result.lines[0].verified)throw new Error(result.error||'Création de test non confirmée.');verification=await call({...payload,operation:'verify'});replay=await call(payload);if(!verification.lines?.[0]?.verified||replay.requestId!==id||replay.lines?.[0]?.articleRef!==result.lines[0].articleRef)throw new Error('Relecture ou protection contre les doublons incorrecte.');
      if(sage){
        // Relecture SQL indépendante du pont : informations libres, PV TTC et catalogue réellement enregistrés.
        stored=await sage.articleCheck(db,result.lines[0].articleRef);
        const expected={'DOUANE':'94036090','NB COLIS ':'2','Coloris':'TEST BLANC'};
        if(!stored||Object.entries(expected).some(([k,v])=>text(stored[k])!==v)||Math.abs(Number(stored.CBM)-0.125)>1e-6||!stored.salePriceTtc||!stored.published||[stored.catalogue1,stored.catalogue2].filter(Boolean).join(' > ')!==catalogue.join(' > '))throw new Error('Informations libres, PV TTC ou catalogue non enregistrés dans Sage : '+JSON.stringify(stored));
        // Bon de commande réel sur l'article technique, relu en SQL puis supprimé avant l'article.
        const opts=await sage.orderOptions(db),depot=opts.depots.find(d=>d.no===opts.defaultDepot)||opts.depots[0],buyer=opts.buyers.find(b=>b.no===opts.defaultBuyer)||opts.buyers[0];
        if(!depot||!buyer)throw new Error('Dépôt ou acheteur indisponible dans HOUSE_TEST.');
        order=await call({operation:'order',database:db,requestId:orderId,supplierCtNum,deviseCode,order:{depotIntitule:depot.label,collaborateurNom:buyer.nom,collaborateurPrenom:buyer.prenom,reference:'HI-TEST',lines:[{articleRef:result.lines[0].articleRef,quantity:2,priceDev:13.37}]}});
        if(!order.ok||!order.piece)throw new Error('Bon de commande de test refusé : '+(order.error||''));
        orderCheck=await sage.orderCheck(db,order.piece);
        if(!orderCheck||Number(orderCheck.doType)!==12||Number(orderCheck.lines)!==1||Number(orderCheck.quantity)!==2||orderCheck.supplierCtNum!==supplierCtNum)throw new Error('Bon de commande de test incorrect : '+JSON.stringify(orderCheck));
      }
    }
    finally{if(order?.piece||order?.uncertain)orderCleanup=await call({operation:'order-remove-test',database:db,requestId:orderId});cleanup=await call({operation:'rollback-test',database:db,requestId:id});}
    if(orderCleanup&&(!orderCleanup.ok||!orderCleanup.absent))throw new Error(orderCleanup.error||'Suppression du bon de commande de test à contrôler dans HOUSE_TEST.');
    if(!cleanup.ok||!cleanup.absent)throw new Error(cleanup.error||'Nettoyage du test à contrôler dans HOUSE_TEST.');
    res.json({ok:true,database:db,requestId:id,requestedRef,articleRef:result.lines[0].articleRef,requestedRefKept:result.lines[0].articleRef===requestedRef,created:true,verified:true,replaySameReference:true,
      libresPvCatalogue:stored?{libres:Object.fromEntries(Object.keys(libres).map(k=>[k.trim(),stored[k]])),salePrice:Number(stored.salePrice),ttc:!!stored.salePriceTtc,published:!!stored.published,catalogue:[stored.catalogue1,stored.catalogue2].filter(Boolean).join(' > ')}:null,
      order:orderCheck?{piece:order.piece,doType:orderCheck.doType,lines:orderCheck.lines,quantity:Number(orderCheck.quantity),removed:!!orderCleanup?.absent}:null,removed:true});
  }));
  return router;
}
