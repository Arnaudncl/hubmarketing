import {startProgress} from './progress-ui.js';
const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export function createNativePanel({can=()=>true,getState,onCreated,onBootstrap=()=>{}}) {
  const el=id=>document.getElementById(id);
  let base='',boot=null,preview=null,fingerprint='',busy=false,storage='',pendingId='',loading=null,stopProgress=null;
  const currentFingerprint=()=>JSON.stringify([getState().database,el('sageSupplier').value,getState().rows]);
  const savePending=()=>{try{localStorage.setItem(storage,JSON.stringify({pendingId,supplier:el('sageSupplier').value}));}catch{/* reçu conservé sur le serveur */}};
  const setBusy=(value,message)=>{busy=value;el('workspace').inert=value;stopProgress?.();stopProgress=value?startProgress(message||'Opération Sage en cours…',base):null;};
  const request=async(path,body)=>{
    const response=await fetch('/api/articles'+path,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',headers:body?{'Content-Type':'application/json'}:undefined,body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(240000)});
    const result=await response.json().catch(()=>({ok:false,error:'Réponse Sage illisible.',uncertain:!!body}));
    if(!response.ok&&!result.uncertain)throw new Error(result.error||'Connexion Sage impossible.');
    return result;
  };
  function resultMessage(result){
    if(result.database!==base)return;
    const verified=(result.lines||[]).filter(l=>l.verified);
    if(verified.length)onCreated(verified,result.requestId);
    el('sageResult').textContent=result.ok&&result.state==='completed'?`${verified.length} article(s) créé(s) et relu(s) dans ${result.database}. Reçu ${result.requestId}.`:result.state==='prepared'?'Prévisualisation préparée ; aucune écriture réalisée.':(result.error||'Résultat à vérifier dans Sage.')+(result.uncertain?' Aucun renvoi automatique.':'');
    el('sageResult').className='native-result '+(result.ok?'success':'failure');el('sageReceipt').hidden=!pendingId;
  }
  function refresh(){
    const state=getState();
    if(base!==state.database){
      base=state.database;boot=null;preview=null;fingerprint='';storage='house:article-native:v1:'+state.username+':'+base;pendingId='';
      try{pendingId=JSON.parse(localStorage.getItem(storage)||'{}').pendingId||'';}catch{/* stockage indisponible */}
      el('sageSupplier').innerHTML='<option value="">Charger les fournisseurs Sage</option>';el('sageSupplier').disabled=true;el('sageResult').textContent='';el('sageConnection').textContent='Connexion à '+base+' à vérifier.';el('sageReceipt').hidden=!pendingId;
      // Lecture automatique de la base choisie : fournisseurs, familles et prochaine référence (+1).
      setTimeout(()=>connect(true));
    }
    if(preview&&fingerprint!==currentFingerprint()){preview=null;el('sagePreview').close();}
    el('sagePrepare').title=can('articles.prepare')?'':'Votre rôle ne permet pas de préparer des articles.';el('sagePrepare').disabled=!can('articles.prepare')||!boot||!state.rows.some(r=>r.validated&&!r.sageCreated&&!r.sageExisting)||busy;el('sageDatabase').textContent=base;
  }
  const connect=quiet=>{
    if(loading?.base===base)return loading.promise;
    const target=base;
    if(quiet)el('sageConnection').textContent='Lecture de '+target+' (fournisseurs, familles, prochaine référence)…';else setBusy(true,'Lecture des fournisseurs et familles dans '+target+'…');
    const promise=load(target).finally(()=>{if(loading?.promise===promise)loading=null;if(!quiet)setBusy(false);refresh();});
    loading={base:target,promise};return promise;
  };
  async function load(target){
    try{
      const result=await request('/bootstrap?database='+encodeURIComponent(target));
      if(target!==base)return;
      if(!result.ok)throw new Error(result.error||'Connexion impossible.');if(result.database!==base)throw new Error('La base retournée ne correspond pas au choix.');
      if(!result.devises?.some(d=>d.code==='USD'))throw new Error('La devise USD doit être configurée dans cette base Sage.');
      boot=result;el('sageSupplier').innerHTML='<option value="">Choisir un fournisseur</option>'+result.fournisseurs.map(f=>`<option value="${escape(f.code)}">${escape(f.code+' · '+f.label)}</option>`).join('');el('sageSupplier').disabled=false;
      try{const supplier=JSON.parse(localStorage.getItem(storage)||'{}').supplier;if(supplier)el('sageSupplier').value=supplier;}catch{/* stockage indisponible */}
      el('familyCodes').innerHTML=result.familles.map(f=>`<option value="${escape(f.code)}">${escape(f.label)}</option>`).join('');el('sageConnection').textContent='Connecté à '+base+' · prochaine référence '+result.nextArRef;
      onBootstrap(result);
    }catch(e){if(target!==base)return;boot=null;el('sageConnection').textContent=e.message;}
  }
  el('sageConnect').onclick=()=>connect(false);
  el('sageSupplier').onchange=()=>{preview=null;savePending();refresh();};
  el('sagePrepare').onclick=async()=>{
    const state=getState(),candidates=state.rows.filter(r=>r.validated&&!r.sageCreated&&!r.sageExisting);
    if(!el('sageSupplier').value){el('sageResult').textContent='Choisissez un fournisseur Sage.';return;}
    setBusy(true,'Contrôle des références dans '+base+'…');
    try{
      const result=await request('/prepare',{database:base,supplierCtNum:el('sageSupplier').value,deviseCode:'USD',rows:candidates});if(!result.ok)throw new Error(result.error||'Préparation refusée.');preview=result;fingerprint=currentFingerprint();
      el('sagePreviewTitle').textContent='Créer '+result.lines.length+' article(s) dans '+base;el('sagePreviewInfo').textContent='Fournisseur '+result.supplierCtNum+' · tarifs USD · aucun mouvement de stock ni commande';
      el('sagePreviewRows').innerHTML=result.lines.map(l=>`<tr><td>${escape(l.articleRef)}</td><td>${escape(l.supplierRef)}</td><td>${escape(l.designation)}</td><td>${escape(l.familyCode)}</td><td>${escape(l.priceDev)}</td><td>${escape(l.conflict||'Nouvel article')}</td></tr>`).join('');
      el('sageConfirm').title=can('articles.create')?'':'Votre rôle ne permet pas de créer des articles dans Sage.';el('sageConfirm').disabled=!can('articles.create')||result.lines.some(l=>!l.isNew||l.conflict);el('sageConfirm').textContent='Créer dans '+base;el('sageConfirmDatabase').value=base==='HOUSE_TEST'?'HOUSE_TEST':'';el('sageConfirmDatabase').readOnly=base==='HOUSE_TEST';el('sageConfirmLabel').textContent=base==='HOUSE'?'Saisir HOUSE pour confirmer la création en production':'Base de test confirmée';if(base==='HOUSE')el('sageConfirm').disabled=true;el('sagePreview').showModal();
    }catch(e){el('sageResult').textContent=e.message;}finally{setBusy(false);refresh();}
  };
  el('sageConfirmDatabase').oninput=()=>{el('sageConfirm').disabled=!can('articles.create')||!preview||preview.lines.some(l=>!l.isNew||l.conflict)||el('sageConfirmDatabase').value!==base;};
  el('sageCancel').onclick=()=>el('sagePreview').close();
  el('sageConfirm').onclick=async()=>{
    if(!preview||fingerprint!==currentFingerprint()||el('sageConfirmDatabase').value!==base)return;
    pendingId=preview.previewId;savePending();el('sagePreview').close();setBusy(true,'Création réelle dans '+base+' en cours. Le reçu est conservé sur le serveur…');
    try{const result=await request('/execute',{previewId:pendingId,confirmDatabase:base});preview=null;resultMessage(result);}
    catch(e){preview=null;el('sageResult').textContent=e.message+' Consultez le dernier résultat Sage avant de renvoyer les articles.';el('sageReceipt').hidden=false;}finally{setBusy(false);refresh();}
  };
  el('sageReceipt').onclick=async()=>{if(!pendingId)return;setBusy(true,'Lecture du reçu Sage…');try{resultMessage(await request('/requests/'+encodeURIComponent(pendingId)));}catch(e){el('sageResult').textContent=e.message;}finally{setBusy(false);refresh();}};
  refresh();return {refresh,get busy(){return busy;}};
}
