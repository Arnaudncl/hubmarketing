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
    return {id,supplierRef:ref,designation:text(row.designation),familyCode:text(row.famille).toUpperCase(),barcode:text(row.barcode),priceDev:Number(row.price),quantity:Number(row.qty),articleRef};
  });
}
// Désignations Sage : majuscules sans accents, 69 caractères maximum (AR_Design), comme le catalogue existant.
export const DESIGNATION_MAX=69;
export function normalizeDesignation(value){return text(value).replace(/Œ/gi,'OE').replace(/Æ/gi,'AE').normalize('NFD').replace(/[̀-ͯ]/g,'').replace(/[’‘`´]/g,"'").replace(/[“”«»]/g,'"').toUpperCase().replace(/\s+/g,' ').trim().slice(0,DESIGNATION_MAX).trim();}
const SUGGEST_PROMPT=['Tu nommes des articles pour le catalogue Sage 100 de House Store, magasin de maison et décoration en Nouvelle-Calédonie.',
  'Pour chaque article, propose 3 désignations françaises différentes, en MAJUSCULES, sans accents, 69 caractères maximum.',
  'Reprends le style des exemples de la base : type de produit en premier, puis caractéristiques utiles (matière, couleur, usage), puis dimensions au format 60X40X75CM.',
  'Ne recopie pas les codes fournisseurs, n’invente ni marque ni caractéristique absente des informations fournies, n’ajoute pas de multiple de colisage (M12…) s’il n’est pas fourni.',
  'Réponds uniquement par un objet JSON : {"<id>":["DESIGNATION 1","DESIGNATION 2","DESIGNATION 3"]}.'].join(' ');
export function parseSuggestions(answer,ids){
  const raw=String(answer||'').replace(/```(?:json)?/gi,''),start=raw.indexOf('{'),end=raw.lastIndexOf('}');
  let data;try{data=JSON.parse(raw.slice(start,end+1));}catch{throw Object.assign(new Error('Réponse de l’assistant illisible. Réessayez.'),{status:502});}
  const out={};for(const id of ids){const list=Array.isArray(data?.[id])?data[id]:[];out[id]=[...new Set(list.map(normalizeDesignation).filter(s=>s.length>2))].slice(0,3);}
  return out;
}
export function createArticlePreparationRouter({identify,dataDir,nativeClient,sage,suggest,log=()=>{}}){
  const router=express.Router(),active=new Map();
  const call=async input=>{if(!nativeClient)throw new Error('Adaptateur Sage natif non configuré.');const out=await nativeClient(input);if(out.database&&out.database!==input.database)throw new Error('Base retournée par Sage incorrecte.');return out;};
  const root=dataDir&&path.join(dataDir,'requests');
  const write=entry=>{if(!root)throw new Error('Stockage des demandes Sage indisponible.');fs.mkdirSync(root,{recursive:true});const file=path.join(root,entry.id+'.json');fs.writeFileSync(file+'.tmp',JSON.stringify(entry));fs.renameSync(file+'.tmp',file);};
  const read=(id,who)=>{if(!/^[0-9a-f-]{36}$/i.test(text(id))||!root)throw Object.assign(new Error('Demande introuvable.'),{status:404});const file=path.join(root,id+'.json');let entry;try{entry=JSON.parse(fs.readFileSync(file,'utf8'));}catch{throw Object.assign(new Error('Demande introuvable.'),{status:404});}if(entry.owner!==who.username)throw Object.assign(new Error('Demande non autorisée pour ce compte.'),{status:403});return entry;};
  const route=handler=>async(req,res)=>{const who=articleIdentity(identify,req,res);if(!who)return;try{if(req.method==='POST'&&req.headers.origin&&new URL(req.headers.origin).host!==req.headers.host)throw Object.assign(new Error('Origine de la demande non autorisée.'),{status:403});await handler(req,res,who);}catch(e){res.status(e.status||e.statusCode||400).json({ok:false,error:e.message,uncertain:!!e.uncertain});}};
  router.get('/me',route(async(_req,res,who)=>res.json({username:who.username,displayName:who.displayName||'',databases:DATABASES,defaultDatabase:'HOUSE_TEST',mode:nativeClient?'native':'preparation'})));
  // Lectures SQL de la base choisie : prochaine référence, références fournisseurs déjà connues, propositions de désignations.
  const sql=()=>{if(!sage)throw Object.assign(new Error('Lecture Sage indisponible sur ce serveur.'),{status:503});return sage;};
  router.get('/next-ref',route(async(req,res)=>{const db=database(req.query.database);res.json({ok:true,database:db,nextArRef:String(await sql().nextRef(db))});}));
  router.post('/lookup',route(async(req,res)=>{
    const db=database(req.body.database),refs=[...new Set((Array.isArray(req.body.refs)?req.body.refs:[]).map(r=>text(r).toUpperCase()).filter(r=>r&&r.length<=64))];
    if(!refs.length||refs.length>500)throw new Error('Entre 1 et 500 références fournisseurs.');
    const matches={};for(const row of await sql().lookup(db,refs))(matches[text(row.supplierRef).toUpperCase()]||=[]).push({...row,principal:!!row.principal,dormant:!!row.dormant,priceDev:row.priceDev==null?null:Number(row.priceDev)});
    res.json({ok:true,database:db,checked:refs.length,matches});
  }));
  router.post('/suggest',route(async(req,res)=>{
    const db=database(req.body.database);
    const lines=(Array.isArray(req.body.lines)?req.body.lines:[]).slice(0,60).map(l=>({id:text(l.id).slice(0,40),fournisseur:text(l.original).slice(0,200),actuelle:text(l.designation).slice(0,120),dimensions:text(l.dimensions).slice(0,60),matiere:text(l.matiere).slice(0,60),famille:text(l.famille).toUpperCase().slice(0,20)})).filter(l=>l.id&&(l.fournisseur||l.actuelle));
    if(!lines.length)throw new Error('Renseignez la désignation fournisseur ou une désignation de départ.');
    if(!suggest)throw Object.assign(new Error('Assistant IA non configuré sur le serveur.'),{status:503});
    let exemples=[];try{if(sage)exemples=await sage.examples(db,[...new Set(lines.map(l=>l.famille).filter(Boolean))]);}catch{/* propositions sans exemples */}
    const answer=await suggest({system:SUGGEST_PROMPT,user:JSON.stringify({exemples:exemples.map(e=>e.designation),articles:lines})});
    res.json({ok:true,database:db,source:'ia',suggestions:parseSuggestions(answer,lines.map(l=>l.id))});
  }));
  router.get('/bootstrap',route(async(req,res)=>{const db=database(req.query.database);const out=await call({operation:'bootstrap',database:db});res.status(out.ok?200:503).json(out);}));
  router.post('/prepare',route(async(req,res,who)=>{
    const db=database(req.body.database),supplierCtNum=text(req.body.supplierCtNum).toUpperCase(),deviseCode=text(req.body.deviseCode).toUpperCase();
    if(!supplierCtNum||!deviseCode)throw new Error('Choisissez le fournisseur et la devise Sage.');
    if(deviseCode!=='USD')throw new Error('Ce module enregistre les tarifs fournisseurs en USD.');
    const lines=mappedRows(req.body.rows);
    if(root&&fs.existsSync(root))for(const file of fs.readdirSync(root).filter(f=>f.endsWith('.json'))){
      const previous=JSON.parse(fs.readFileSync(path.join(root,file),'utf8'));
      if(previous.database===db&&previous.supplierCtNum===supplierCtNum&&['sending','uncertain'].includes(previous.state)&&previous.lines.some(l=>lines.some(next=>next.supplierRef.toUpperCase()===l.supplierRef.toUpperCase())))throw Object.assign(new Error('Une demande précédente sur ces références doit être vérifiée dans Sage avant une nouvelle création.'),{status:409});
    }
    const result=await call({operation:'prepare',database:db,supplierCtNum,deviseCode,lines});
    if(!result.ok)return res.status(400).json(result);
    if(!Array.isArray(result.lines)||result.lines.length!==lines.length||result.lines.some((l,i)=>l.id!==lines[i].id))throw new Error('Prévisualisation Sage incohérente.');
    const preview={id:randomUUID(),owner:who.username,database:db,supplierCtNum,deviseCode,createdAt:new Date().toISOString(),state:'prepared',lines:result.lines};write(preview);
    res.json({ok:true,previewId:preview.id,database:db,supplierCtNum,deviseCode,lines:preview.lines,expiresAt:new Date(Date.now()+10*60*1000).toISOString()});
  }));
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
      try{const result=await call({operation:'execute',database:entry.database,requestId:entry.id,supplierCtNum:entry.supplierCtNum,deviseCode:entry.deviseCode,lines:entry.lines});entry.result=result;entry.state=result.ok?'completed':result.uncertain?'uncertain':'failed';write(entry);log({user:who.displayName||who.username,action:`Création articles ${entry.database} : ${result.lines?.filter(l=>l.verified).length||0} relus, état ${entry.state}`,requestId:entry.id});return result;}
      catch(e){entry.state='uncertain';write(entry);throw Object.assign(e,{uncertain:true});}
    };
    if(!active.has(entry.id))active.set(entry.id,execute().finally(()=>active.delete(entry.id)));
    const result=await active.get(entry.id);res.status(result.ok?200:result.uncertain?409:400).json(result);
  }));
  router.get('/requests/:id',route(async(req,res,who)=>{const entry=read(req.params.id,who);if(entry.result)return res.json(entry.result);if(entry.state==='prepared')return res.json({ok:true,state:'prepared',database:entry.database,requestId:entry.id});const receipt=await call({operation:'receipt',database:entry.database,requestId:entry.id});if(receipt.ok&&receipt.state==='completed'){entry.result=receipt;entry.state='completed';write(entry);}res.json(receipt);}));
  router.post('/self-test',route(async(req,res,who)=>{
    const ip=String(req.socket.remoteAddress||'').replace(/^::ffff:/,'');
    if(!['127.0.0.1','::1'].includes(ip)||req.headers['x-forwarded-for']||!who.permissions?.has?.('admin'))return res.status(403).json({ok:false,error:'Test réservé au serveur local administrateur.'});
    const db='HOUSE_TEST',boot=await call({operation:'bootstrap',database:db});if(!boot.ok)throw new Error(boot.error||'Connexion de test impossible.');
    const id=randomUUID(),supplierCtNum=boot.fournisseurs?.[0]?.code,familyCode=boot.familles?.[0]?.code,deviseCode=boot.devises?.find(d=>d.code==='USD')?.code;
    if(!supplierCtNum||!familyCode||!deviseCode)throw new Error('Fournisseur, famille ou devise USD indisponible dans HOUSE_TEST.');
    // Référence demandée = prochaine + 1 (un numéro sauté) : prouve que le pont conserve la référence du brouillon.
    const requestedRef=String(Number(boot.nextArRef)+1);
    const input={database:db,supplierCtNum,deviseCode,lines:[{id:'integration-test',supplierRef:'HI-TEST-'+id.replaceAll('-','').slice(0,8).toUpperCase(),designation:'TEST MODULE ARTICLES Étagère – '+id.slice(0,8),familyCode,barcode:'',quantity:1,priceDev:13.37,articleRef:requestedRef}]};
    const prepared=await call({...input,operation:'prepare'});if(!prepared.ok||prepared.lines.some(l=>!l.isNew))throw new Error(prepared.error||'Préparation de test refusée.');
    if(prepared.lines[0].articleRef!==requestedRef)throw new Error('Référence demandée '+requestedRef+' non conservée par le pont : '+prepared.lines[0].articleRef);
    const payload={...input,operation:'execute',requestId:id,lines:prepared.lines};
    const result=await call(payload);let verification,replay,cleanup;
    try{if(!result.ok||result.lines?.length!==1||!result.lines[0].verified)throw new Error(result.error||'Création de test non confirmée.');verification=await call({...payload,operation:'verify'});replay=await call(payload);if(!verification.lines?.[0]?.verified||replay.requestId!==id||replay.lines?.[0]?.articleRef!==result.lines[0].articleRef)throw new Error('Relecture ou protection contre les doublons incorrecte.');}
    finally{cleanup=await call({operation:'rollback-test',database:db,requestId:id});}
    if(!cleanup.ok||!cleanup.absent)throw new Error(cleanup.error||'Nettoyage du test à contrôler dans HOUSE_TEST.');
    res.json({ok:true,database:db,requestId:id,requestedRef,articleRef:result.lines[0].articleRef,requestedRefKept:result.lines[0].articleRef===requestedRef,created:true,verified:true,replaySameReference:true,removed:true});
  }));
  return router;
}
