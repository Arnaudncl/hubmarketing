// Étape 5 : bon de commande achat Sage pour toutes les lignes de la proforma présentes dans Sage (créées ou déjà existantes).
import {startProgress} from './progress-ui.js';
const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money=value=>new Intl.NumberFormat('fr-FR',{minimumFractionDigits:2,maximumFractionDigits:2}).format(Number(value)||0);
export function orderLines(rows){
  return rows.filter(r=>(r.sageCreated||r.sageExisting)&&Number(r.qty)>0&&r.houseRef).map(r=>({id:r.id,articleRef:r.houseRef,ref:r.ref,designation:r.designation,qty:Number(r.qty),price:Number(r.price)||0,status:r.sageCreated?'Créé':'Existant'}));
}
export function createOrderPanel({can=()=>true,getState,getSupplier,onOrdered}){
  const el=id=>document.getElementById(id);
  // source : création de l'historique choisie (sinon le brouillon actuel) ; history : dernières créations de la base.
  let options=null,preview=null,busy=false,stopProgress=null,source=null,history=[];
  const currentLines=()=>source?source.lines:orderLines(getState().rows);
  const request=async(path,body)=>{
    const response=await fetch('/api/articles'+path,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',headers:body?{'Content-Type':'application/json'}:undefined,body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(240000)});
    const result=await response.json().catch(()=>({ok:false,error:'Réponse Sage illisible.',uncertain:!!body}));
    if(!response.ok&&!result.uncertain)throw new Error(result.error||'Serveur indisponible.');
    return result;
  };
  const setBusy=(value,message)=>{busy=value;el('workspace').inert=value;stopProgress?.();stopProgress=value?startProgress(message||'Opération Sage en cours…',getState().database):null;};
  function showResult(result,fromDraft=true){
    const {database}=getState();
    if(result.database&&result.database!==database)return;
    if(result.ok&&result.piece){if(fromDraft)onOrdered({piece:result.piece,orderId:result.orderId,verified:!!result.verified,lines:result.lines});el('orderResult').textContent=`Bon de commande ${result.piece} créé dans ${database} : ${result.lines} ligne(s)${result.verified?', relu dans Sage (type, fournisseur, lignes et quantités).':'. Relecture à contrôler dans Sage.'}`;}
    else if(result.state==='prepared')el('orderResult').textContent='Bon de commande préparé, jamais envoyé : aucune écriture dans Sage.';
    else el('orderResult').textContent=(result.error||'Résultat à vérifier dans Sage.')+(result.uncertain?' Aucun renvoi automatique : consultez le dernier bon de commande.':'');
    el('orderResult').className='native-result '+(result.ok&&result.verified?'success':'failure');
  }
  function refresh(){
    const {database,rows}=getState(),lastOrder=source?null:getState().lastOrder,lines=currentLines();
    el('orderDatabase').textContent=database;
    const supplier=getSupplier(),current=el('orderSupplier').value;el('orderSupplier').innerHTML=supplier.options;el('orderSupplier').disabled=!supplier.loaded;el('orderSupplier').value=current||supplier.value||'';
    el('orderRows').innerHTML=lines.map(l=>`<tr><td>${escape(l.articleRef)}</td><td>${escape(l.ref)}</td><td>${escape(l.designation)}</td><td><span class="pill ${l.status==='Créé'?'ok':'existing'}">${l.status}</span></td><td>${l.qty.toLocaleString('fr-FR')}</td><td>${money(l.price)}</td><td>${money(l.qty*l.price)}</td></tr>`).join('')||'<tr><td colspan="7" class="hint">Aucune ligne présente dans Sage : créez les articles (étape 4) ou vérifiez les références (étape 3).</td></tr>';
    el('orderQty').textContent=lines.reduce((s,l)=>s+l.qty,0).toLocaleString('fr-FR');el('orderTotal').textContent=money(lines.reduce((s,l)=>s+l.qty*l.price,0));
    const excluded=rows.length-lines.length;el('orderExcluded').textContent=excluded?`${excluded} ligne(s) de la proforma pas encore dans Sage ou sans quantité : non commandée(s).`:'';
    el('orderPrepare').title=can('articles.order.prepare')?'':'Votre rôle ne permet pas de préparer une commande.';el('orderPrepare').disabled=!can('articles.order.prepare')||busy||!lines.length||!options||!el('orderSupplier').value||!el('orderDepot').value||!el('orderBuyer').value||!!lastOrder?.piece;
    el('orderReceipt').hidden=!lastOrder?.orderId;
    if(lastOrder?.piece&&!el('orderResult').textContent)el('orderResult').textContent=`Bon de commande ${lastOrder.piece} déjà créé pour ce brouillon.`;
    if(options)el('orderState').textContent=lastOrder?.piece?`Bon ${lastOrder.piece} créé. Videz le brouillon pour une nouvelle proforma.`:`${lines.length} ligne(s) à commander.`+(source?.orders?.length?` Déjà commandé depuis cette création : ${source.orders.map(o=>o.piece).join(', ')} ; un nouveau bon sera créé.`:'');
    if(source)el('orderExcluded').textContent=`Création du ${new Date(source.createdAt).toLocaleString('fr-FR')} · fournisseur ${source.supplierCtNum} : articles créés et relus dans Sage.`;
  }
  // Historique : créations du compte dans la base, du plus récent au plus ancien, avec les bons déjà passés.
  async function loadHistory(){
    const {database}=getState();
    try{const data=await request('/history?database='+encodeURIComponent(database));if(data.database!==getState().database)return;history=data.history||[];}catch{history=[];}
    el('orderSource').innerHTML='<option value="">Brouillon actuel</option>'+history.map(h=>`<option value="${escape(h.id)}">${escape(new Date(h.createdAt).toLocaleString('fr-FR',{dateStyle:'short',timeStyle:'short'})+' · '+h.supplierCtNum+' · '+h.count+' article(s) · '+money(h.total)+' USD'+(h.orders.length?' · commandé '+h.orders.map(o=>o.piece).join(', '):''))}</option>`).join('');
    el('orderSource').value=source&&history.some(h=>h.id===source.id)?source.id:'';if(source){const h=history.find(x=>x.id===source.id);if(h)source.orders=h.orders;else source=null;}
    refresh();
  }
  el('orderSource').onchange=async()=>{
    const id=el('orderSource').value;preview=null;el('orderResult').textContent='';
    if(!id){source=null;return refresh();}
    try{const data=await request('/history/'+encodeURIComponent(id));source={...data,orders:history.find(h=>h.id===id)?.orders||[]};if([...el('orderSupplier').options].some(o=>o.value===data.supplierCtNum))el('orderSupplier').value=data.supplierCtNum;}
    catch(e){source=null;el('orderSource').value='';el('orderResult').textContent=e.message;}
    refresh();
  };
  async function load(){
    const {database}=getState();options=null;source=null;el('orderResult').textContent='';loadHistory();el('orderState').textContent='Lecture des dépôts et acheteurs de '+database+'…';refresh();
    try{
      const data=await request('/order-options?database='+encodeURIComponent(database));if(data.database!==getState().database)return null;options=data;
      el('orderDepot').innerHTML=data.depots.map(d=>`<option value="${d.no}" ${d.no===data.defaultDepot?'selected':''}>${escape(d.no+' · '+d.label)}</option>`).join('');
      el('orderBuyer').innerHTML='<option value="">Choisir l’acheteur</option>'+data.buyers.map(b=>`<option value="${b.no}" ${b.no===data.defaultBuyer?'selected':''}>${escape(b.no+' · '+[b.nom,b.prenom].filter(Boolean).join(' '))}</option>`).join('');
    }catch(e){el('orderState').textContent='Options du bon de commande indisponibles : '+e.message;}
    refresh();return options;
  }
  ['orderSupplier','orderDepot','orderBuyer'].forEach(id=>el(id).onchange=()=>{preview=null;refresh();});
  el('orderPrepare').onclick=async()=>{
    const {database}=getState(),lines=currentLines();setBusy(true,'Contrôle du bon de commande…');
    try{
      preview=await request('/order/prepare',{database,supplierCtNum:el('orderSupplier').value,depot:Number(el('orderDepot').value),buyer:Number(el('orderBuyer').value),reference:el('orderReference').value.trim(),lines,...(source?{sourceId:source.id}:{})});
      if(!preview.ok)throw new Error(preview.error||'Préparation refusée.');
      el('orderPreviewTitle').textContent=`Créer le bon de commande dans ${database}`;
      el('orderPreviewInfo').textContent=`Fournisseur ${preview.supplierCtNum} · dépôt ${preview.depot.label} · acheteur ${[preview.buyer.nom,preview.buyer.prenom].filter(Boolean).join(' ')} · ${preview.lines.length} ligne(s) · ${money(preview.total)} USD${preview.reference?' · réf. '+preview.reference:''}. Un bon de commande ne crée aucun mouvement de stock.`;
      el('orderConfirmDatabase').value=database==='HOUSE_TEST'?'HOUSE_TEST':'';el('orderConfirmDatabase').readOnly=database==='HOUSE_TEST';
      el('orderConfirmLabel').textContent=database==='HOUSE'?'Saisir HOUSE pour confirmer la création en production':'Base de test confirmée';el('orderConfirm').title=can('articles.order.create')?'':'Votre rôle ne permet pas de créer une commande dans Sage.';el('orderConfirm').disabled=!can('articles.order.create')||database==='HOUSE';el('orderPreview').showModal();
    }catch(e){el('orderResult').textContent=e.message;el('orderResult').className='native-result failure';}finally{setBusy(false);refresh();}
  };
  el('orderConfirmDatabase').oninput=()=>{el('orderConfirm').disabled=!can('articles.order.create')||!preview||el('orderConfirmDatabase').value!==getState().database;};
  el('orderCancel').onclick=()=>el('orderPreview').close();
  el('orderConfirm').onclick=async()=>{
    const {database}=getState();if(!preview||el('orderConfirmDatabase').value!==database)return;
    const orderId=preview.orderId,fromDraft=!source;if(fromDraft)onOrdered({orderId,pending:true});el('orderPreview').close();setBusy(true,'Création du bon de commande dans '+database+'. Le reçu est conservé sur le serveur…');
    try{showResult(await request('/order/execute',{orderId,confirmDatabase:database}),fromDraft);if(!fromDraft)loadHistory();}
    catch(e){el('orderResult').textContent=e.message+' Consultez le dernier bon de commande avant tout nouvel envoi.';el('orderResult').className='native-result failure';}
    finally{preview=null;setBusy(false);refresh();}
  };
  // Consultation seule : lit le résultat ou le reçu, n'envoie jamais le bon de commande.
  el('orderReceipt').onclick=async()=>{const {lastOrder}=getState();if(!lastOrder?.orderId)return;setBusy(true,'Lecture du reçu…');try{showResult(await request('/order/'+encodeURIComponent(lastOrder.orderId)));}catch(e){el('orderResult').textContent=e.message;}finally{setBusy(false);refresh();}};
  return {refresh,load,get busy(){return busy;}};
}
