import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import {APPLICATIONS,canAccessApp,effectiveApplications} from './applications.js';
import {DEFAULT_ROLES,PERMISSIONS,sanitizeAccess,resolveAccess,createAccessStore} from './access.js';
import {createCampaignsRouter} from './router.js';
import {createInventoryRouter} from '../inventory/router.js';
import {appsFor} from '../portal/apps.js';
import {createHouseAccess} from '../../../deploy/hflow-access/houseAccess.js';

test('applications : migration, exceptions utilisateur et administration',()=>{
  const a=sanitizeAccess({roles:{...DEFAULT_ROLES,custom:{label:'Comptoir',permissions:['sales.create','inventory.count'],applications:{portal:true,store:true,inventory:false,campaigns:false,insight:false,hflow:true},hflowRole:'dock'}},users:[
    {username:'jean',role:'custom',applicationOverrides:{hflow:false,inventory:true,unknown:true}},
  ]});
  const who=resolveAccess(a,'jean');
  assert.equal(canAccessApp(who,'hflow'),false);assert.equal(canAccessApp(who,'inventory'),true);
  assert.equal(who.hflowRole,'dock');assert.equal(canAccessApp(who,'insight'),false);
  assert.deepEqual(appsFor(who).map(x=>x.id),['inventaire','inventaire-direction']);
  assert.equal(a.users[0].applicationOverrides.unknown,undefined);
  assert.equal(effectiveApplications({isAdmin:true}).insight,true);
  assert.equal(sanitizeAccess({roles:DEFAULT_ROLES}).roles.vendeur.applications.insight,false);
});

test('Cadran : fermé par défaut, ouvert par rôle ou par exception',()=>{
  const roles={...DEFAULT_ROLES,compta:{label:'Compta',permissions:['view'],applications:{cadran:true}}};
  const a=sanitizeAccess({roles,users:[{username:'g',role:'gerant'},{username:'c',role:'compta'},{username:'x',role:'gerant',applicationOverrides:{cadran:true}},{username:'n',role:'compta',applicationOverrides:{cadran:false}}]});
  assert.deepEqual(['g','c','x','n'].map(u=>canAccessApp(resolveAccess(a,u),'cadran')),[false,true,true,false]);
  assert.ok(appsFor(resolveAccess(a,'c')).some(x=>x.id==='cadran'));
});

test('applications : anciens éditeurs préservent les accès et le profil H-Flow',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'house-app-access-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const store=createAccessStore({dataDir:dir});
  store.save({roles:{...DEFAULT_ROLES,custom:{label:'Test',permissions:['view'],applications:{campaigns:false,portal:false},hflowRole:'dock'}},users:[{username:'jean',role:'custom',applicationOverrides:{insight:false}}]},'test');
  store.save({roles:{...DEFAULT_ROLES,custom:{label:'Renommé',permissions:['view']}},users:[{username:'jean',role:'custom'}]},'ancien écran');
  const who=resolveAccess(store.get(),'jean');
  assert.equal(canAccessApp(who,'campaigns'),false);assert.equal(canAccessApp(who,'portal'),false);assert.equal(canAccessApp(who,'insight'),false);assert.equal(who.hflowRole,'dock');
});

test('API : retrait Campagnes appliqué immédiatement ; rôle personnalisé et garde administrateur',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'house-role-api-'));
  const store=createAccessStore({dataDir:dir});
  store.save({roles:{...DEFAULT_ROLES,superviseur:{label:'Superviseur',permissions:['admin']}},users:[
    {username:'admin.test',role:'superviseur',auth:'local'},
    {username:'jean',role:'vendeur',auth:'windows'},
  ]},'test');
  store.setPassword('admin.test','Test-Password8','test');
  const router=createCampaignsRouter({dataDir:dir,isServerLocal:()=>false,resolveSession:req=>req.headers['x-user']?{username:req.headers['x-user'],mode:'password'}:null,runReportingQuery:async()=>[],isReportingEnabled:()=>false});
  const app=express();app.use(router);const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
  t.after(async()=>{await new Promise(r=>server.close(r));fs.rmSync(dir,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+server.address().port;
  const login=await fetch(base+'/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'admin.test',password:'Test-Password8'})});
  const cookie=login.headers.get('set-cookie').split(';')[0];
  const put=body=>fetch(base+'/admin/access',{method:'PUT',headers:{'Content-Type':'application/json',Cookie:cookie},body:JSON.stringify(body)});
  const current=store.get();
  assert.equal((await put(current)).status,200);
  assert.equal((await put({...current,users:current.users.filter(u=>u.username!=='admin.test')})).status,400);
  assert.equal((await put({...current,users:current.users.map(u=>u.username==='jean'?{...u,role:'removed'}:u)})).status,400);
  assert.equal((await fetch(base+'/',{headers:{'x-user':'jean'}})).status,200);
  const revoked={...store.get()};revoked.roles.vendeur.applications.campaigns=false;store.save(revoked,'test');
  assert.equal((await fetch(base+'/',{headers:{'x-user':'jean'}})).status,403);
  assert.equal((await fetch(base+'/me',{headers:{'x-user':'jean'}})).status,200);
  // Vendeur sans Campagnes : photo et caractéristiques des étiquettes restent accessibles (droit labels.print).
  const extras=await fetch(base+'/labels/extras?refs=320009',{headers:{'x-user':'jean'}});
  assert.equal(extras.status,200);assert.ok('items' in await extras.json());
  // Campagnes validées à étiqueter : lisibles depuis House Store ; le reste de Campagnes reste fermé.
  assert.equal((await fetch(base+'/labels/campaigns',{headers:{'x-user':'jean'}})).status,200);
  assert.equal((await fetch(base+'/labels',{headers:{'x-user':'jean'}})).status,403);
  // L'adresse de photo rendue par /labels/extras doit s'ouvrir avec le même compte (contrôle de server/index.js).
  const photos=user=>router.canReadProductPhotos({headers:user?{'x-user':user}:{}});
  assert.equal(photos('jean'),true);assert.equal(photos('inconnu'),false);assert.equal(photos(''),false);
  const noLabels=store.get();noLabels.roles.vendeur.permissions=noLabels.roles.vendeur.permissions.filter(p=>p!=='labels.print');store.save(noLabels,'test');
  assert.equal(photos('jean'),false);
  assert.equal((await fetch(base+'/labels/campaigns',{headers:{'x-user':'jean'}})).status,403);
});

test('API Magasin et Inventaire : les accès sont indépendants des droits détaillés',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'house-inventory-access-'));
  const profiles={
    store:{store:true,inventory:false},inventory:{store:false,inventory:true},none:{store:false,inventory:false},
  };
  const app=express();app.use(createInventoryRouter({dataDir:dir,identify:req=>({who:{username:'jean',permissions:new Set(['inventory.count','sales.create']),applications:profiles[req.headers['x-profile']]}}),runQuery:async()=>[],runReportingQuery:async()=>[],sageSalesApi:{status:async()=>({ok:true,salesVersion:1,database:'HOUSE'})},readDatabase:()=> 'HOUSE'}));
  const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
  t.after(async()=>{await new Promise(r=>server.close(r));fs.rmSync(dir,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+server.address().port;
  const get=(p,profile)=>fetch(base+p,{headers:{'x-profile':profile}});
  assert.equal((await get('/sales/status','store')).status,200);
  assert.equal((await get('/','store')).status,403);
  assert.equal((await get('/sales/status','inventory')).status,403);
  assert.equal((await get('/','inventory')).status,200);
  assert.equal((await get('/me','none')).status,403);
  const me=await(await get('/me','store')).json();assert.ok(!me.permissions.includes('inventory.count'));
});

test('H-Flow : profil central, retrait, compte supprimé et service indisponible',async()=>{
  let access={managed:true,allowed:true,role:'dock'};
  const check=createHouseAccess({fetchImpl:async()=>new Response(JSON.stringify(access))});
  const original={username:'jean',role:'admin'};
  assert.equal((await check(original)).role,'dock');
  access.allowed=false;assert.equal(await check(original),null);
  access={managed:false};assert.equal(await check({...original,houseManaged:true}),null);
  assert.equal((await check(original)).role,'admin');
  const down=createHouseAccess({fetchImpl:async()=>new Response('',{status:503})});
  await assert.rejects(down(original));
  assert.equal(APPLICATIONS.length,9);assert.ok(PERMISSIONS.length);
});
