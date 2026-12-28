import {createNativePanel} from './native-ui.js';
import {createOrderPanel} from './order-ui.js';
import {FAMILY_CODES,HEADINGS,DRAFT_HEADINGS,newArticle,referenceAt,articleErrors,exportValues,draftValues,csvCell,extractArticles,textLines,normalizeRef,localSuggestions,supplierText,LIBRES,linesTotal,lineAmountGap,amountCheck} from './logic.js';
import {MAPPING_FIELDS,pdfGrid,sheetGrid,headerLabels,guessHeaderRow,guessMapping,draftMapping,mappingSignature,applyMapping,documentTotal} from './mapping.js';
const el=id=>document.getElementById(id);
const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const number=value=>new Intl.NumberFormat('fr-FR',{minimumFractionDigits:2,maximumFractionDigits:2}).format(Number(value)||0);
let nativePanel;
let database='HOUSE_TEST',username='',rows=[],start=1,source='Saisie manuelle',proformaTotal='',step=1,lastOrder=null,catalogueOptions=[],storageKey='',selected=new Set(),importing=false,toastTimer,orderPanel;
function toast(message){el('toast').textContent=message;el('toast').hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>el('toast').hidden=true,5500);}
function save(){try{localStorage.setItem(storageKey,JSON.stringify({version:1,database,rows,start,source,proformaTotal,step,lastOrder}));el('saveState').textContent='Brouillon sauvegardé sur ce navigateur.';}catch{el('saveState').textContent='Sauvegarde indisponible : exportez votre travail avant de quitter.';}}
function restore(){try{const data=JSON.parse(localStorage.getItem(storageKey)||'null');if(!data||data.version!==1||!Array.isArray(data.rows))return;rows=data.rows.map(r=>newArticle({...r,ref:String(r.ref??''),houseRef:String(r.houseRef??''),designation:String(r.designation??''),famille:String(r.famille??'')}));start=data.start||1;source=String(data.source||'Brouillon restauré');proformaTotal=Number.isFinite(Number(data.proformaTotal))&&data.proformaTotal!==''&&data.proformaTotal!=null?Number(data.proformaTotal):'';step=[1,2,3,4,5].includes(data.step)?data.step:rows.length?2:1;lastOrder=data.lastOrder&&typeof data.lastOrder==='object'&&(data.lastOrder.database||'HOUSE_TEST')===database?data.lastOrder:null;
  // Anciens brouillons au format HOUSE-000001 : renumérotés en références numériques.
  if(rows.some(r=>!r.sageCreated&&/^HOUSE-/i.test(r.houseRef)))renumber(start);}catch{toast('Le brouillon précédent ne peut pas être restauré.');}}
// Références numériques consécutives (+1) ; les fiches créées dans Sage et les références saisies à la main sont conservées.
function renumber(from){start=from;const fixed=r=>r.sageCreated||r.manualRef||r.sageExisting;const kept=new Set(rows.filter(fixed).map(r=>normalizeRef(r.houseRef)));let n=from;rows=rows.map(r=>{if(fixed(r))return r;while(kept.has(String(n)))n++;const ref=String(n++);kept.add(ref);return r.houseRef===ref?r:{...r,houseRef:ref};});}
function errors(row){return articleErrors(row,rows);}
function validRows(){return rows.filter(r=>(r.validated||r.sageCreated)&&!errors(r).length);}
function visibleRows(){const q=el('search').value.trim().toLocaleLowerCase('fr');const filter=el('statusFilter').value;return rows.filter(r=>{const err=errors(r);const valid=r.validated&&!err.length;return [r.houseRef,r.ref,r.designation,r.famille,r.original].join(' ').toLocaleLowerCase('fr').includes(q)&&(filter==='all'||filter==='valid'&&valid||filter==='pending'&&!valid||filter==='error'&&err.length||filter==='amount'&&lineAmountGap(r)!==0&&(lineAmountGap(r)!==null||amountCheck(rows).known>0));});}
// Article déjà dans Sage : référence, désignation, famille et code-barres repris de la base et verrouillés.
const EXISTING_LOCKED=['houseRef','ref','designation','famille','barcode',...LIBRES.map(l=>l.key)];
// Catalogue Sage : déduit de la famille (catalogue le plus fréquent de ses articles), modifiable ; verrouillé pour un article déjà dans Sage.
const catalogueText=path=>(path||[]).join(' › ');
function catalogueCell(r){
  const value=(r.catalogue||[]).join(' > '),locked=r.sageCreated||r.sageExisting;
  if(locked||!catalogueOptions.length)return `<span class="catalogue-text">${esc(catalogueText(r.catalogue)||'—')}</span>${r.catalogueShare&&!locked?`<small>${r.catalogueShare} % de la famille</small>`:''}`;
  const opts=catalogueOptions.includes(value)||!value?catalogueOptions:[value,...catalogueOptions];
  return `<select data-catalogue="${esc(r.id)}" aria-label="Catalogue Sage"><option value="">—</option>${opts.map(o=>`<option value="${esc(o)}" ${o===value?'selected':''}>${esc(o.replace(' > ',' › '))}</option>`).join('')}</select>${r.catalogueShare&&!r.catalogueManual?`<small>Famille : ${r.catalogueShare} % des articles</small>`:''}`;
}
async function fillCatalogues(ids){
  const target=database,list=rows.filter(r=>(!ids||ids.has(r.id))&&!r.sageCreated&&!r.sageExisting&&!r.catalogueManual&&r.famille.trim());if(!list.length)return;
  try{
    const data=await api('/family-catalogues',{database:target,families:[...new Set(list.map(r=>r.famille.trim().toUpperCase()))]});if(target!==database)return;
    const ids2=new Set(list.map(r=>r.id));
    rows=rows.map(r=>{if(!ids2.has(r.id))return r;const c=data.catalogues[r.famille.trim().toUpperCase()];return c?{...r,catalogue:c.path,catalogueShare:c.share}:{...r,catalogue:[],catalogueShare:null};});save();render();
  }catch{/* catalogue à choisir manuellement */}
}
// Étapes : terminées (✓), étape affichée (surlignée) et prochaine étape conseillée.
const STEP_LABELS=['Import','Fiches','Vérification Sage','Création','Bon de commande'];
function stepsDone(){
  const open=rows.filter(r=>!r.sageCreated&&!r.sageExisting);
  return {1:rows.length>0,2:rows.length>0&&rows.every(r=>r.sageCreated||(r.validated||r.sageExisting)&&!errors(r).length),3:rows.length>0&&rows.every(r=>r.sageChecked||r.sageCreated||r.sageExisting),4:rows.length>0&&!open.length,5:!!lastOrder?.piece};
}
function renderSteps(){
  const done=stepsDone(),next=[1,2,3,4,5].find(n=>!done[n]);
  document.querySelectorAll('#steps .step').forEach(b=>{const n=Number(b.dataset.step);b.classList.toggle('current',n===step);b.classList.toggle('done',!!done[n]);b.classList.toggle('next',n===next&&n!==step);b.setAttribute('aria-current',n===step?'step':'false');b.querySelector('[data-state]').textContent=done[n]?'✓':n===next?'À faire':'';});
  document.querySelectorAll('[data-steps]').forEach(s=>{s.hidden=!s.dataset.steps.split(' ').includes(String(step));});
  const aside=el('stepAside');aside.hidden=![...aside.children].some(c=>!c.hidden);el('layout').classList.toggle('single',aside.hidden);
}
// Dépôts, acheteurs et catalogue de la base choisie (le catalogue alimente la colonne du tableau).
async function loadOrderOptions(){const opts=await orderPanel?.load();if(opts){catalogueOptions=[...new Set(opts.catalogues.map(c=>[c.catalogue1,c.catalogue2].filter(Boolean).join(' > ')).filter(Boolean))];render();}}
function goStep(n){step=n;save();render();el('steps').scrollIntoView({block:'nearest'});if(n===5)orderPanel?.load();}
// Écart entre le total des lignes et le total de la proforma : rapprochement au centime.
function renderTotals(){
  const total=linesTotal(rows),gap=proformaTotal===''?null:Math.round((total-proformaTotal)*100)/100;
  el('sum').textContent=number(total);if(document.activeElement!==el('proformaTotal'))el('proformaTotal').value=proformaTotal===''?'':proformaTotal;
  el('totalGap').textContent=gap===null?'Saisissez le total de la proforma pour contrôler.':gap===0?'✓ Égal au total de la proforma':`Écart ${gap>0?'+':''}${number(gap)} USD avec la proforma`;
  el('totalGap').className='total-gap '+(gap===null?'':gap===0?'ok':'bad');
  // Rapprochement ligne à ligne : montre où se trouve l'écart (quantité ou prix modifié, ligne ajoutée hors proforma).
  const check=amountCheck(rows),parts=[];
  if(check.gaps.length)parts.push(`${check.gaps.length} ligne(s) où quantité × prix ≠ montant proforma : `+check.gaps.slice(0,4).map(r=>`${r.ref||r.houseRef} (${lineAmountGap(r)>0?'+':''}${number(lineAmountGap(r))})`).join(', ')+(check.gaps.length>4?'…':''));
  if(check.outside.length)parts.push(`${check.outside.length} ligne(s) absente(s) de la proforma (${number(linesTotal(check.outside))} USD)`);
  el('lineGaps').hidden=!parts.length;el('lineGaps').innerHTML=parts.map(esc).join('<br>')+(parts.length?' <button type="button" id="showGaps" class="link">Afficher ces lignes</button>':'');
  if(parts.length)el('showGaps').onclick=()=>{el('search').value='';el('statusFilter').value='amount';render();el('tableWrap').scrollIntoView({block:'start'});};
}
function field(r,key,label){return `<input data-id="${esc(r.id)}" data-field="${key}" aria-label="${label}" ${r.sageCreated||r.sageExisting&&EXISTING_LOCKED.includes(key)?'disabled':''} value="${esc(r[key])}" ${['qty','price'].includes(key)?`type="number" min="${key==='qty'?'0.001':'0'}" step="any"`:''} ${key==='famille'?'list="familyCodes"':''}>`;}
function render(){
  const shown=visibleRows(),valid=validRows();
  el('database').value=database;el('databaseState').textContent=database+(database==='HOUSE_TEST'?' · Base de test':' · Base de production');el('databaseState').classList.toggle('production',database==='HOUSE');el('targetBadge').textContent=el('databaseState').textContent;
  el('count').textContent=rows.length;el('validated').textContent=valid.length;el('remaining').textContent=rows.length-valid.length;renderTotals();
  el('source').textContent=source;el('startRef').value=start;el('startRefBase').textContent=database;el('shown').textContent=`${shown.length} article(s) affiché(s)`;el('selected').textContent=`${selected.size} sélectionné(s)`;
  el('empty').hidden=rows.length>0;el('tableWrap').hidden=rows.length===0;el('xlsx').disabled=valid.length===0;el('xlsxDraft').disabled=rows.length===0;el('csv').disabled=valid.length===0;
  el('validateSelection').disabled=!selected.size;el('deleteSelection').disabled=!selected.size;el('applyFamily').disabled=!selected.size;el('validateAll').disabled=!rows.length;
  el('selectAll').checked=shown.length>0&&shown.every(r=>selected.has(r.id));el('selectAll').indeterminate=shown.some(r=>selected.has(r.id))&&!el('selectAll').checked;
  // Champ en cours de saisie conservé (valeur, focus) si une lecture Sage asynchrone redessine le tableau.
  const active=document.activeElement,keep=active?.dataset?.field&&el('bodyRows').contains(active)?{id:active.dataset.id,field:active.dataset.field,value:active.value,start:active.selectionStart,end:active.selectionEnd}:null;
  nativePanel?.refresh();orderPanel?.refresh();renderSteps();
  el('bodyRows').innerHTML=shown.map(r=>{const issues=errors(r),valid=r.validated&&!issues.length;return `<tr class="${selected.has(r.id)?'selected':''}"><td><input type="checkbox" data-select="${esc(r.id)}" aria-label="Sélectionner ${esc(r.ref||'cet article')}" ${selected.has(r.id)?'checked':''}></td><td>${field(r,'houseRef','Référence HOUSE')}</td><td>${field(r,'ref','Référence fournisseur')}<small>${r.page?'Page '+esc(r.page):'Saisie manuelle'}</small></td><td>${field(r,'designation','Désignation française')}<small>${esc(r.original)}</small>${!r.sageCreated&&!r.sageExisting&&r.suggestions?.length?`<span class="suggestions" aria-label="Désignations proposées">${r.suggestions.map(v=>`<button type="button" data-action="pick" data-id="${esc(r.id)}" data-value="${esc(v)}" title="Utiliser cette désignation">${esc(v)}</button>`).join('')}</span>`:''}</td><td>${field(r,'famille','Famille Sage')}${!r.sageCreated&&!r.sageExisting&&!r.famille&&r.familySuggestions?.length?`<span class="suggestions families" aria-label="Familles proposées">${r.familySuggestions.map(f=>`<button type="button" data-action="pick-family" data-id="${esc(r.id)}" data-value="${esc(f.code)}" title="${esc((f.label?f.label+' · ':'')+f.share+' % des articles similaires')}">${esc(f.code)}<small>${esc(f.label)} · ${f.share} %</small></button>`).join('')}</span>`:''}</td><td>${catalogueCell(r)}</td><td>${field(r,'barcode','Code-barres')}</td><td>${field(r,'dimensions','Dimensions')}</td><td>${field(r,'matiere','Matière')}</td><td>${field(r,'qty','Quantité')}</td><td>${field(r,'price','Prix unitaire USD')}</td><td>${number(Number(r.qty)*Number(r.price))}${lineAmountGap(r)?`<small class="amount-gap" title="Montant de la ligne sur la proforma">Proforma ${number(r.amount)} · écart ${lineAmountGap(r)>0?'+':''}${number(lineAmountGap(r))}</small>`:''}</td>${LIBRES.map(l=>`<td class="libre-col">${field(r,l.key,l.label)}</td>`).join('')}<td><span class="pill ${valid?'ok':''} ${r.sageExisting?'existing':''}">${r.sageCreated?'Créé dans Sage':r.sageExisting?'Déjà dans Sage · '+esc(r.sageExisting.articleRef):valid?'Validé':issues.length?'À compléter':'À valider'}</span>${r.sageExisting?`<small class="existing-info">${esc([r.sageExisting.supplierCtNum+(r.sageExisting.supplierName?' '+r.sageExisting.supplierName:''),r.sageExisting.priceDev!=null?number(r.sageExisting.priceDev)+' '+(r.sageExisting.currency||''):'',r.sageExisting.dormant?'en sommeil':'',r.sageExisting.count>1?r.sageExisting.count+' articles Sage pour cette référence':''].filter(Boolean).join(' · '))}. Non recréé.</small>`:''}${issues.length?`<ul class="errors">${issues.map(e=>'<li>'+esc(e)+'</li>').join('')}</ul>`:''}</td><td><span class="row-tools"><span class="grip" draggable="true" data-drag="${esc(r.id)}" title="Glisser pour déplacer" aria-hidden="true"><i class="fa-solid fa-grip-vertical"></i></span><button data-action="up" data-id="${esc(r.id)}" aria-label="Monter ${esc(r.ref||'cet article')}" title="Monter"><i class="fa-solid fa-arrow-up" aria-hidden="true"></i></button><button data-action="down" data-id="${esc(r.id)}" aria-label="Descendre ${esc(r.ref||'cet article')}" title="Descendre"><i class="fa-solid fa-arrow-down" aria-hidden="true"></i></button><button data-action="insert" data-id="${esc(r.id)}" aria-label="Insérer une ligne sous ${esc(r.ref||'cet article')}" title="Insérer une ligne dessous"><i class="fa-solid fa-plus" aria-hidden="true"></i></button>${r.sageCreated||r.sageExisting?'':`<button data-action="suggest" data-id="${esc(r.id)}" aria-label="Proposer des désignations pour ${esc(r.ref||'cet article')}" title="Proposer des désignations"><i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i></button>`}</span><button data-action="validate" data-id="${esc(r.id)}">${valid?'✓ Validé':'Valider'}</button><button class="text-danger" data-action="delete" data-id="${esc(r.id)}" aria-label="Supprimer ${esc(r.ref||'cet article')}">Supprimer</button></td></tr>`;}).join('');
  if(keep){const input=el('bodyRows').querySelector(`[data-id="${CSS.escape(keep.id)}"][data-field="${keep.field}"]`);if(input&&!input.disabled){const saved=input.value;input.value=keep.value;input.focus();if(keep.start!=null)try{input.setSelectionRange(keep.start,keep.end);}catch{/* champ numérique */}
    // Valeur réinjectée : le navigateur ne déclenche plus « change » à la sortie du champ, on le fait si la saisie diffère.
    if(keep.value!==saved)input.addEventListener('blur',()=>{if(input.value!==saved)input.dispatchEvent(new Event('change',{bubbles:true}));},{once:true});}}
}
function allocate(newRows){let index=0;const used=new Set(rows.map(r=>r.houseRef.toUpperCase()));return newRows.map(r=>{if(r.manualRef&&r.houseRef&&!used.has(r.houseRef.toUpperCase())){used.add(r.houseRef.toUpperCase());return {...r,validated:false};}let ref;do{ref=referenceAt(start,index++);}while(ref&&used.has(ref.toUpperCase()));used.add(ref.toUpperCase());return {...r,houseRef:ref,manualRef:false,validated:false};});}
// Insertion et déplacement : l'ordre des lignes détermine la numérotation +1 des références.
function insertAfter(id){const index=rows.findIndex(r=>r.id===id);if(index<0)return;const row=newArticle();rows.splice(index+1,0,row);renumber(start);el('search').value='';el('statusFilter').value='all';save();render();el('bodyRows').querySelector(`[data-field="ref"][data-id="${CSS.escape(row.id)}"]`)?.focus();}
function moveRow(id,targetId,after){const from=rows.findIndex(r=>r.id===id);if(from<0||id===targetId)return;const [row]=rows.splice(from,1);let to=rows.findIndex(r=>r.id===targetId);if(to<0){rows.splice(from,0,row);return;}rows.splice(to+(after?1:0),0,row);renumber(start);save();render();}
// Lectures de la base choisie (SQL, lecture seule) : prochaine référence et articles déjà connus par leur référence fournisseur.
async function api(path,body){const res=await fetch('/api/articles'+path,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',headers:body?{'Content-Type':'application/json'}:undefined,body:body?JSON.stringify(body):undefined});const data=await res.json().catch(()=>({}));if(!res.ok||data.ok===false)throw new Error(data.error||'Serveur indisponible.');return data;}
function applyNextRef(next){if(!Number.isSafeInteger(next)||next<1)return;const before=rows.map(r=>r.houseRef).join();renumber(next);el('startRefHint').textContent=`Reprise de ${database} : plus grande référence numérique existante + 1 = ${next}, puis +1 par article. Une référence saisie à la main est conservée.`;save();render();if(rows.length&&before!==rows.map(r=>r.houseRef).join())toast('Références renumérotées à partir de '+next+' ('+database+').');}
async function loadNextRef(){const target=database;el('startRefHint').textContent='Lecture de la prochaine référence dans '+target+'…';try{const data=await api('/next-ref?database='+encodeURIComponent(target));if(target===database)applyNextRef(Number(data.nextArRef));}catch(e){if(target===database)el('startRefHint').textContent='Prochaine référence non lue ('+e.message+'). Elle sera reprise à la connexion Sage.';}}
let checking=0;
async function checkExisting(ids){
  const target=database,list=rows.filter(r=>!r.sageCreated&&normalizeRef(r.ref)&&(!ids||ids.has(r.id)));if(!list.length)return;
  const run=++checking;el('checkSage').disabled=true;el('existingState').textContent='Recherche des références fournisseurs dans '+target+'…';
  try{
    const data=await api('/lookup',{database:target,refs:[...new Set(list.map(r=>normalizeRef(r.ref)))]});if(target!==database)return;
    const checked=new Set(list.map(r=>r.id));let found=0,released=0;
    rows=rows.map(r=>{
      if(!checked.has(r.id))return r;const matches=data.matches[normalizeRef(r.ref)]||[];
      // Référence modifiée et plus connue de Sage : la fiche redevient une création, renumérotée.
      if(!matches.length){if(!r.sageExisting)return {...r,sageChecked:true};released++;const {sageExisting,...rest}=r;return {...rest,houseRef:'',validated:false,sageChecked:true};}
      const m=matches.find(x=>x.principal)||matches[0];found++;
      return {...r,houseRef:m.articleRef,designation:m.designation||r.designation,famille:m.familyCode||r.famille,barcode:m.barcode||r.barcode,...Object.fromEntries(LIBRES.map(l=>[l.key,m.libres?.[l.key]??r[l.key]])),suggestions:[],manualRef:false,validated:false,sageChecked:true,catalogue:m.catalogue||[],catalogueShare:null,sageExisting:{articleRef:m.articleRef,supplierCtNum:m.supplierCtNum,supplierName:m.supplierName,priceDev:m.priceDev,currency:m.currency,dormant:m.dormant,count:new Set(matches.map(x=>x.articleRef)).size,database:target}};
    });
    // Références libérées (article reconnu ou redevenu une création) : numérotation +1 recalculée sans trou.
    if(found||released)renumber(start);save();render();
    el('existingState').textContent=`${found} article(s) déjà dans ${target} sur ${list.length} vérifié(s)${found?' : informations reprises de la base, ils ne seront pas recréés':''}.`;
    if(found)toast(`${found} article(s) déjà dans ${target} : informations Sage reprises.`);
  }catch(e){if(target===database)el('existingState').textContent='Vérification impossible : '+e.message;}
  finally{if(run===checking)el('checkSage').disabled=false;}
}
// Familles proposées d'après les articles de la base dont la désignation contient les mêmes mots (BUREAU → MEUBUR).
async function suggestFamilies(ids){
  const target=database,list=rows.filter(r=>(!ids||ids.has(r.id))&&!r.sageCreated&&!r.sageExisting&&!r.famille.trim()&&r.designation.trim());if(!list.length)return;
  try{
    const data=await api('/suggest-families',{database:target,lines:list.map(r=>({id:r.id,designation:r.designation}))});if(target!==database)return;
    rows=rows.map(r=>data.suggestions[r.id]?{...r,familySuggestions:data.suggestions[r.id]}:r);save();render();
  }catch{/* propositions de familles indisponibles : saisie manuelle */}
}
// Propositions de désignations : assistant IA du serveur (style de la base), sinon propositions locales.
async function suggestDesignations(ids){
  // Une fiche se nomme à partir de la désignation fournisseur ou d'une désignation de départ ; sans l'une ni l'autre, rien à proposer.
  const open=rows.filter(r=>ids.has(r.id)&&!r.sageCreated&&!r.sageExisting),list=open.filter(r=>supplierText(r)||r.designation.trim());
  if(!list.length)return toast(open.length?`Aucune description pour ${open.length} fiche(s) : réimportez le document en associant la colonne de description à « Désignation fournisseur » dans le mapping, ou saisissez une désignation de départ.`:'Aucune fiche à nommer.');
  el('suggestNames').disabled=true;toast(`Propositions de désignations pour ${list.length} fiche(s)…`);let suggestions,local='';
  try{const data=await api('/suggest',{database,lines:list.slice(0,60).map(r=>({id:r.id,original:supplierText(r),designation:r.designation,dimensions:r.dimensions,matiere:r.matiere,famille:r.famille}))});suggestions=data.suggestions;}
  catch(e){local=e.message;suggestions=Object.fromEntries(list.map(r=>[r.id,localSuggestions(r)]));}
  finally{el('suggestNames').disabled=false;}
  let count=0;rows=rows.map(r=>suggestions[r.id]?.length?(count++,{...r,suggestions:suggestions[r.id]}):r);save();render();suggestFamilies(ids);
  toast(local?`Assistant IA indisponible (${local}) : ${count} proposition(s) locale(s).`:`${count} fiche(s) avec propositions : cliquez sur une désignation pour l’utiliser.`);
}
function validate(ids){let count=0,blocked=0;rows=rows.map(r=>{if(!ids.has(r.id))return r;if(errors(r).length){blocked++;return {...r,validated:false};}count++;return {...r,validated:true};});save();render();toast(`${count} article(s) validé(s)${blocked?` · ${blocked} à compléter`:''}.`);}
function download(blob,name){const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),3000);}
const scriptLoads=new Map();
function loadScript(name){if(scriptLoads.has(name))return scriptLoads.get(name);const pending=new Promise((resolve,reject)=>{const s=document.createElement('script');const timeout=setTimeout(()=>{s.remove();scriptLoads.delete(name);reject(new Error('Chargement de la bibliothèque expiré. Réessayez.'));},20000);s.src='/articles/vendor/'+name;s.onload=()=>{clearTimeout(timeout);resolve();};s.onerror=()=>{clearTimeout(timeout);scriptLoads.delete(name);s.remove();reject(new Error('Bibliothèque locale indisponible : '+name));};document.head.append(s);});scriptLoads.set(name,pending);return pending;}
// Brouillon complet, validé ou non ; réimportable via « Importer » (mapping reconnu automatiquement).
async function exportDraft(){if(!rows.length)return toast('Le brouillon est vide.');try{
  await loadScript('xlsx.full.min.js');const XLSX=window.XLSX,book=XLSX.utils.book_new(),sheet=XLSX.utils.aoa_to_sheet([DRAFT_HEADINGS,...draftValues(rows)]);
  sheet['!cols']=DRAFT_HEADINGS.map((_,i)=>({wch:[2,3].includes(i)?45:16}));XLSX.utils.book_append_sheet(book,sheet,'Brouillon');
  XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([['Brouillon Création d’articles','Informations'],['Base',database],['Source',source],['Exporté le',new Date().toLocaleString('fr-FR')],['Articles',rows.length],['Réimport','Importer ce fichier dans le module : les colonnes sont reconnues automatiquement. Ne pas renommer les en-têtes de la feuille Brouillon.'],['Références','Renumérotées +1 depuis la base choisie à la réimport, sauf si « Référence article (conserver) » est associée.'],['Validation','Les fiches réimportées sont à valider de nouveau.']]),'À lire');
  XLSX.writeFile(book,'HOUSE_articles_'+database+'_brouillon.xlsx');toast(`${rows.length} article(s) exporté(s) dans le brouillon Excel.`);
}catch(e){toast('Export impossible : '+e.message);}}
async function exportArticles(format){const valid=validRows();if(!valid.length)return toast('Validez au moins un article complet.');try{
  if(format==='csv'){download(new Blob(['\ufeff'+[[...HEADINGS,'Base cible'],...exportValues(valid).map(row=>[...row,database])].map(row=>row.map(csvCell).join(';')).join('\r\n')],{type:'text/csv;charset=utf-8'}),'HOUSE_articles_'+database+'_preparation_Sage100.csv');}
  else{await loadScript('xlsx.full.min.js');const XLSX=window.XLSX;const book=XLSX.utils.book_new(),sheet=XLSX.utils.aoa_to_sheet([[...HEADINGS,'Base cible'],...exportValues(valid).map(row=>[...row,database])]);sheet['!cols']=HEADINGS.map((_,i)=>({wch:i===2?55:22}));XLSX.utils.book_append_sheet(book,sheet,'Articles validés');XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([['Préparation Sage 100','Informations'],['Source',source],['Base cible',database],['Mode','Préparation uniquement, aucune écriture Sage'],['Références','AR_Ref numérique : plus grande référence de la base + 1, attribuée définitivement lors de la création Sage'],['Familles','Vérifier les codes dans votre base Sage'],['Prix','AF_PrixDev en USD : aucune conversion monétaire'],['Quantités','QteAchat informative, ne crée aucun mouvement de stock'],['Mapping','À valider avant import réel'],['Articles validés',valid.length]]),'À lire');XLSX.writeFile(book,'HOUSE_articles_'+database+'_preparation_Sage100.xlsx');}
  toast(`${valid.length} article(s) exporté(s).`);
}catch(e){toast('Export impossible : '+e.message);}}
function addImported(extracted,name,docTotal=null){if(docTotal!=null&&proformaTotal==='')proformaTotal=docTotal;rows=[...rows.map(r=>({...r,validated:false})),...allocate(extracted)];source=name;el('fileName').textContent=name;save();render();const added=new Set(extracted.map(r=>r.id));checkExisting(added).then(()=>suggestFamilies(added)).then(()=>fillCatalogues(added));step=2;toast(`${extracted.length} article(s) ajouté(s). Vérifiez les champs et renseignez les quantités.`);}
async function importFile(file){
  if(!file||importing)return;
  const pdf=/\.pdf$/i.test(file.name);
  if(!pdf&&!/\.(xlsx|xls|csv)$/i.test(file.name))return toast('Choisissez un fichier PDF, Excel ou CSV.');
  if(file.size>20*1024*1024)return toast('Le fichier dépasse 20 Mo.');
  importing=true;el('pdf').disabled=true;el('importStatus').textContent='Lecture du document…';let doc;
  try{
    if(pdf){await loadScript('pdf.min.js');window.pdfjsLib.GlobalWorkerOptions.workerSrc='/articles/vendor/pdf.worker.min.js';doc=await window.pdfjsLib.getDocument({data:await file.arrayBuffer(),isEvalSupported:false}).promise;if(doc.numPages>100)throw new Error('Limite de 100 pages par document.');const pages=[],positioned=[];
      for(let n=1;n<=doc.numPages;n++){el('importStatus').textContent=`Analyse de la page ${n} / ${doc.numPages}…`;const page=await doc.getPage(n),content=await page.getTextContent();pages.push({page:n,text:textLines(content.items)});positioned.push({page:n,items:content.items.map(i=>({str:i.str,x:i.transform[4],y:i.transform[5]}))});}
      const grid=pdfGrid(positioned);if(!grid.rows.length)throw new Error('Aucun texte lisible. Utilisez un PDF contenant du texte ou créez les fiches manuellement.');
      openMapping({name:file.name,sheets:[{name:'PDF',grid}],pages});}
    else{await loadScript('xlsx.full.min.js');const data=await file.arrayBuffer();
      // CSV : UTF-8, sinon Windows-1252 (export CSV d'Excel en français).
      let text;if(/\.csv$/i.test(file.name))try{text=new TextDecoder('utf-8',{fatal:true}).decode(data);}catch{text=new TextDecoder('windows-1252').decode(data);}
      const book=text===undefined?window.XLSX.read(data,{type:'array',cellDates:true}):window.XLSX.read(text.replace(/^﻿/,''),{type:'string',raw:true});
      const sheets=book.SheetNames.map(name=>({name,grid:sheetGrid(window.XLSX.utils.sheet_to_json(book.Sheets[name],{header:1,raw:true,defval:''}))})).filter(s=>s.grid.rows.length);
      if(!sheets.length)throw new Error('Le fichier ne contient aucune ligne.');openMapping({name:file.name,sheets});}
  }catch(e){toast('Import : '+e.message);}finally{if(doc)await doc.destroy();importing=false;el('pdf').disabled=false;el('pdf').value='';el('importStatus').textContent='';}
}
// Mapping manuel : l'utilisateur associe chaque colonne du document à un champ article ; mémorisé par présentation d'en-tête.
let mapping=null;
const mappingKey=signature=>'house:article-mapping:v1:'+username+':'+signature;
const mappingGrid=()=>mapping.sheets[mapping.sheet].grid;
function savedMapping(grid,headerRow){const signature=mappingSignature(grid,headerRow);if(!signature)return null;try{const map=JSON.parse(localStorage.getItem(mappingKey(signature))||'null');return map&&Object.values(map).every(i=>Number.isInteger(i)&&i>=0&&i<grid.columns)?map:null;}catch{return null;}}
function setupSheet(){const grid=mappingGrid();mapping.headerRow=guessHeaderRow(grid);const draft=draftMapping(grid,mapping.headerRow);mapping.draft=!!draft;mapping.map=draft||savedMapping(grid,mapping.headerRow)||guessMapping(grid,mapping.headerRow);
  el('mappingHeader').innerHTML='<option value="-1">Aucune (colonnes A, B, C…)</option>'+grid.rows.slice(0,20).map((r,i)=>`<option value="${i}">Ligne ${i+1} · ${esc(r.cells.filter(c=>String(c).trim()).slice(0,4).join(' | ').slice(0,70))}</option>`).join('');renderMapping();}
function renderMapping(){
  const grid=mappingGrid(),{headerRow,map}=mapping,labels=headerLabels(grid,headerRow),byColumn=new Map();
  for(const f of MAPPING_FIELDS)if(Number.isInteger(map[f.key]))byColumn.set(map[f.key],[...(byColumn.get(map[f.key])||[]),f.label]);
  el('mappingTitle').textContent='Associer les colonnes · '+mapping.name;el('mappingInfo').textContent=`${grid.rows.length} ligne(s) lue(s), ${grid.columns} colonne(s). Choisissez la colonne correspondant à chaque champ ; « Ignorer » laisse le champ vide.`;
  el('mappingSheetLabel').hidden=mapping.sheets.length<2;el('mappingSheet').innerHTML=mapping.sheets.map((s,i)=>`<option value="${i}" ${i===mapping.sheet?'selected':''}>${esc(s.name)}</option>`).join('');el('mappingHeader').value=String(headerRow);
  const select=f=>`<label>${esc(f.label)}${f.required?' *':''}<select data-map="${f.key}" class="${Number.isInteger(map[f.key])?'set':''}"><option value="">— Ignorer —</option>${labels.map((l,i)=>`<option value="${i}" ${map[f.key]===i?'selected':''}>${esc(l.slice(0,60))}</option>`).join('')}</select></label>`;
  el('mappingFields').innerHTML=MAPPING_FIELDS.filter(f=>!f.group).map(select).join('')+`<h3 class="mapping-group">Informations libres Sage</h3>`+MAPPING_FIELDS.filter(f=>f.group==='libres').map(select).join('');
  el('mappingHead').innerHTML='<tr>'+labels.map((l,i)=>`<th class="${byColumn.has(i)?'mapped':''}">${esc(l.slice(0,40))}${byColumn.has(i)?`<small>${esc(byColumn.get(i).join(' + '))}</small>`:''}</th>`).join('')+'</tr>';
  el('mappingRows').innerHTML=grid.rows.slice(headerRow+1,headerRow+16).map(r=>'<tr>'+labels.map((_,i)=>`<td class="${byColumn.has(i)?'mapped':''}" title="${esc(r.cells[i])}">${esc(r.cells[i])}</td>`).join('')+'</tr>').join('');
  const preview=applyMapping(grid,{headerRow,map,draft:mapping.draft}),count=preview.length;
  // Contrôle avant import : total des lignes face au total lu dans le document.
  mapping.documentTotal=documentTotal(grid,headerRow,map);const lineGaps=amountCheck(preview).gaps.length,total=linesTotal(preview),pieces=preview.reduce((s,r)=>s+(Number(r.qty)||0),0),gap=mapping.documentTotal==null?null:Math.round((total-mapping.documentTotal)*100)/100;
  el('mappingTotal').textContent=count?`Total des lignes : ${number(total)} USD · ${pieces.toLocaleString('fr-FR')} pièce(s)`+(gap===null?' · aucun total repéré dans le document.':` · total du document : ${number(mapping.documentTotal)} USD · `+(gap===0?'✓ égal':`écart ${gap>0?'+':''}${number(gap)} USD`))+(lineGaps?` · ${lineGaps} ligne(s) où quantité × prix ≠ montant`:''):'';
  el('mappingTotal').className='hint total-gap '+(gap===null||!count?'':gap===0&&!lineGaps?'ok':'bad');
  if(mapping.draft)el('mappingInfo').textContent='Brouillon Excel du module reconnu : colonnes associées automatiquement. Les références article seront renumérotées +1 depuis '+database+' sauf si « Référence article (conserver) » est associée.';
  el('mappingCount').textContent=Number.isInteger(map.ref)?`${count} article(s) seront importés.`+(Number.isInteger(map.original)||Number.isInteger(map.designation)?'':' Attention : aucune colonne de description associée (« Désignation fournisseur ») ; les désignations ne pourront pas être proposées.'):'Associez au moins la colonne « Référence fournisseur ».';
  el('mappingImport').disabled=!count;el('mappingImport').textContent=count?`Importer ${count} article(s)`:'Importer';el('mappingAuto').hidden=!mapping.pages;
}
function openMapping(source){mapping={...source,sheet:0};setupSheet();el('mappingDialog').showModal();}
function bind(){
  nativePanel=createNativePanel({can,getState:()=>({database,username,rows}),onBootstrap:boot=>{if(boot.database===database)applyNextRef(Number(boot.nextArRef));},onCreated:(created,requestId)=>{rows=rows.map(r=>{const native=created.find(c=>c.id===r.id);return native?{...r,houseRef:native.articleRef,ref:native.supplierRef,sageCreated:true,sageDatabase:database,sageRequestId:requestId,validated:true}:r;});save();render();}});
  orderPanel=createOrderPanel({can,getState:()=>({database,rows,lastOrder}),getSupplier:()=>({options:el('sageSupplier').innerHTML,loaded:!el('sageSupplier').disabled,value:el('sageSupplier').value}),
    onOrdered:o=>{lastOrder=o.pending?{orderId:o.orderId,database}:{...lastOrder,...o,database};save();render();}});
  el('steps').onclick=e=>{const b=e.target.closest('.step');if(b)goStep(Number(b.dataset.step));};
  el('database').onchange=()=>{const next=el('database').value;if(!['HOUSE','HOUSE_TEST'].includes(next))return;if(importing||nativePanel?.busy){el('database').value=database;return toast('Attendez la fin de l’import PDF.');}save();database=next;storageKey='house:article-creation:v1:'+username+':'+database;rows=[];start=1;source='Saisie manuelle';proformaTotal='';lastOrder=null;step=1;el('orderResult').textContent='';selected.clear();el('search').value='';el('statusFilter').value='all';el('fileName').textContent='Aucun document importé.';restore();render();toast('Brouillon '+database+' ouvert.');el('existingState').textContent='';loadNextRef().then(()=>checkExisting()).then(()=>fillCatalogues());loadOrderOptions();};
  el('familyCodes').innerHTML=FAMILY_CODES.map(f=>`<option value="${f}"></option>`).join('');
  el('newArticle').onclick=()=>{rows.push(...allocate([newArticle()]));el('search').value='';el('statusFilter').value='all';save();render();el('bodyRows').lastElementChild?.querySelector('[data-field="ref"]')?.focus();};
  el('loadDemo').onclick=async()=>{try{if(rows.length&&!confirm('Remplacer le brouillon par l’exemple GUANDAXING ?'))return;const res=await fetch('/articles/demo.json');if(!res.ok)throw new Error('Exemple indisponible');const sample=await res.json();rows=[];selected.clear();rows=allocate(sample.map(r=>newArticle({...r,famille:/desk|laptop/i.test(r.original)?'ARTBUR':'',barcode:''})));source='Exemple GUANDAXING · 06/10/2026';el('fileName').textContent='Exemple fournisseur préchargé';el('search').value='';el('statusFilter').value='all';save();render();checkExisting().then(()=>fillCatalogues());toast('Exemple chargé. Attribuez les familles puis validez les articles.');}catch(e){toast(e.message);}};
  el('bodyRows').onchange=e=>{const t=e.target;if(t.dataset.catalogue){const row=rows.find(r=>r.id===t.dataset.catalogue);if(row&&!row.sageCreated&&!row.sageExisting){row.catalogue=t.value?t.value.split(' > '):[];row.catalogueManual=true;row.validated=false;save();render();}return;}if(t.dataset.select){if(t.checked)selected.add(t.dataset.select);else selected.delete(t.dataset.select);render();return;}if(t.dataset.field){const row=rows.find(r=>r.id===t.dataset.id);if(!row||row.sageCreated)return;row[t.dataset.field]=['ref','famille','houseRef'].includes(t.dataset.field)?t.value.trim().toUpperCase():t.value;
    // Référence saisie à la main : conservée lors des renumérotations ; vidée : reprend la numérotation de la base.
    if(t.dataset.field==='houseRef'){row.manualRef=!!row.houseRef;if(!row.houseRef)renumber(start);}
    if(t.dataset.field==='designation')row.familySuggestions=[];
    row.validated=false;save();render();if(t.dataset.field==='ref')checkExisting(new Set([row.id]));if(t.dataset.field==='designation')suggestFamilies(new Set([row.id]));if(t.dataset.field==='famille'){row.catalogueManual=false;fillCatalogues(new Set([row.id]));}}};
  el('bodyRows').onclick=e=>{const t=e.target.closest('button');if(!t)return;if(t.dataset.action==='validate')validate(new Set([t.dataset.id]));
    if(t.dataset.action==='insert')insertAfter(t.dataset.id);
    if(t.dataset.action==='suggest')suggestDesignations(new Set([t.dataset.id]));
    if(t.dataset.action==='pick'){const row=rows.find(r=>r.id===t.dataset.id);if(row&&!row.sageCreated&&!row.sageExisting){row.designation=t.dataset.value;row.suggestions=[];row.validated=false;save();render();suggestFamilies(new Set([row.id]));}}
    if(t.dataset.action==='pick-family'){const row=rows.find(r=>r.id===t.dataset.id);if(row&&!row.sageCreated&&!row.sageExisting){row.famille=t.dataset.value;row.familySuggestions=[];row.catalogueManual=false;row.validated=false;save();render();fillCatalogues(new Set([row.id]));}}
    if(['up','down'].includes(t.dataset.action)){const shown=visibleRows(),i=shown.findIndex(r=>r.id===t.dataset.id),other=shown[i+(t.dataset.action==='up'?-1:1)];if(other)moveRow(t.dataset.id,other.id,t.dataset.action==='down');el('bodyRows').querySelector(`[data-action="${t.dataset.action}"][data-id="${CSS.escape(t.dataset.id)}"]`)?.focus();}if(t.dataset.action==='delete'){const r=rows.find(r=>r.id===t.dataset.id);if(r&&confirm('Supprimer cet article du brouillon ?')){rows=rows.filter(r=>r.id!==t.dataset.id);selected.delete(t.dataset.id);save();render();}}};
  let dragged='';
  el('bodyRows').ondragstart=e=>{dragged=e.target.closest('[data-drag]')?.dataset.drag||'';if(!dragged)return e.preventDefault();e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('text/plain',dragged);e.target.closest('tr').classList.add('dragging');};
  el('bodyRows').ondragover=e=>{const tr=e.target.closest('tr');if(!dragged||!tr)return;e.preventDefault();el('bodyRows').querySelectorAll('.drop-before,.drop-after').forEach(x=>x.classList.remove('drop-before','drop-after'));const r=tr.getBoundingClientRect();tr.classList.add(e.clientY>r.top+r.height/2?'drop-after':'drop-before');};
  el('bodyRows').ondrop=e=>{const tr=e.target.closest('tr'),target=tr?.querySelector('[data-drag]')?.dataset.drag;if(!dragged||!target)return;e.preventDefault();const after=tr.classList.contains('drop-after');if(target!==dragged)moveRow(dragged,target,after);dragged='';};
  el('bodyRows').ondragend=()=>{dragged='';el('bodyRows').querySelectorAll('.dragging,.drop-before,.drop-after').forEach(x=>x.classList.remove('dragging','drop-before','drop-after'));};
  el('selectAll').onchange=e=>{visibleRows().forEach(r=>{if(e.target.checked)selected.add(r.id);else selected.delete(r.id);});render();};
  el('search').oninput=render;el('statusFilter').onchange=render;
  el('startRef').onchange=()=>{const n=Number(el('startRef').value);if(!Number.isSafeInteger(n)||n<1||!Number.isSafeInteger(n+rows.length)){toast('Saisissez un entier strictement positif valide.');el('startRef').value=start;return;}if(rows.length&&!confirm('Renuméroter les références article (hors saisies manuelles et articles créés) ?')){el('startRef').value=start;return;}renumber(n);save();render();};
  el('applyFamily').onclick=()=>{const family=el('bulkFamily').value.trim();if(!family)return toast('Renseignez un code famille.');rows=rows.map(r=>selected.has(r.id)&&!r.sageCreated&&!r.sageExisting?{...r,famille:family,catalogueManual:false,validated:false}:r);save();render();fillCatalogues(new Set(selected));};
  el('validateAll').onclick=()=>validate(new Set(rows.map(r=>r.id)));el('validateSelection').onclick=()=>validate(selected);
  el('deleteSelection').onclick=()=>{if(!selected.size||!confirm(`Supprimer les ${selected.size} article(s) sélectionné(s) ?`))return;rows=rows.filter(r=>!selected.has(r.id));selected.clear();save();render();};
  el('clear').onclick=()=>{if(!confirm('Vider le brouillon de ce navigateur ?'))return;rows=[];proformaTotal='';lastOrder=null;step=1;selected.clear();source='Saisie manuelle';el('fileName').textContent='Aucun document importé.';save();render();};
  el('checkSage').onclick=()=>checkExisting();
  el('suggestNames').onclick=()=>{const ids=selected.size?new Set(selected):new Set(rows.filter(r=>!r.designation).map(r=>r.id));suggestDesignations(ids.size?ids:new Set(rows.map(r=>r.id)));};
  el('csv').onclick=()=>exportArticles('csv');el('xlsxDraft').onclick=exportDraft;el('xlsx').onclick=()=>exportArticles('xlsx');el('pdf').onchange=e=>importFile(e.target.files[0]);
  el('mappingSheet').onchange=()=>{mapping.sheet=Number(el('mappingSheet').value);setupSheet();};
  el('mappingHeader').onchange=()=>{mapping.headerRow=Number(el('mappingHeader').value);const grid=mappingGrid();mapping.draft=!!draftMapping(grid,mapping.headerRow);if(!Object.keys(mapping.map).length)mapping.map=savedMapping(grid,mapping.headerRow)||guessMapping(grid,mapping.headerRow);renderMapping();};
  el('mappingFields').onchange=e=>{const key=e.target.dataset.map;if(!key)return;if(e.target.value==='')delete mapping.map[key];else mapping.map[key]=Number(e.target.value);renderMapping();};
  el('mappingCancel').onclick=()=>{mapping=null;el('mappingDialog').close();};
  el('mappingAuto').onclick=()=>{const extracted=extractArticles(mapping.pages);if(!extracted.length)return toast('Détection automatique : aucun article repéré. Associez les colonnes manuellement.');el('mappingDialog').close();addImported(extracted,mapping.name,mapping.documentTotal);mapping=null;};
  el('mappingImport').onclick=()=>{const grid=mappingGrid(),extracted=applyMapping(grid,mapping);if(!extracted.length)return;const signature=mappingSignature(grid,mapping.headerRow);if(signature)try{localStorage.setItem(mappingKey(signature),JSON.stringify(mapping.map));}catch{/* mapping non mémorisé */}el('mappingDialog').close();addImported(extracted,mapping.name,mapping.documentTotal);mapping=null;};
  el('proformaTotal').onchange=()=>{const v=el('proformaTotal').value.trim();const n=Number(v.replace(/\s/g,'').replace(',','.'));if(v&&(!Number.isFinite(n)||n<0)){toast('Saisissez un montant positif.');el('proformaTotal').value=proformaTotal;return;}proformaTotal=v?Math.round(n*100)/100:'';save();renderTotals();};
  // Colonnes des informations libres : affichage mémorisé sur ce navigateur.
  const showLibres=value=>{el('articlesTable').classList.toggle('hide-libres',!value);el('showLibres').checked=value;try{localStorage.setItem('house:article-libres-visible',value?'1':'0');}catch{/* préférence non mémorisée */}};
  el('showLibres').onchange=()=>showLibres(el('showLibres').checked);let visible=true;try{visible=localStorage.getItem('house:article-libres-visible')!=='0';}catch{/* défaut : visibles */}showLibres(visible);
  el('dropzone').ondragover=e=>{e.preventDefault();el('dropzone').classList.add('drag');};el('dropzone').ondragleave=()=>el('dropzone').classList.remove('drag');el('dropzone').ondrop=e=>{e.preventDefault();el('dropzone').classList.remove('drag');importFile(e.dataTransfer.files[0]);};
}
// Droits du compte (articles.*) ; un serveur plus ancien ne les envoie pas : le serveur reste seul juge.
let rights=null;const can=right=>!rights||rights.includes(right);
async function init(){try{const res=await fetch('/api/articles/me',{credentials:'same-origin',cache:'no-store'});const who=await res.json().catch(()=>({}));if(!res.ok){el('access').innerHTML=res.status===401?'Connectez-vous sur le <a href="/">portail House</a> pour accéder au module.':esc(who.error||'Votre compte ne dispose pas de l’accès Création d’articles. Demandez-le à votre administrateur.');return;}username=who.username;rights=Array.isArray(who.rights)?who.rights:null;database='HOUSE_TEST';storageKey='house:article-creation:v1:'+username+':'+database;el('userName').textContent=who.displayName||who.username;restore();bind();render();el('access').hidden=true;el('workspace').hidden=false;loadNextRef().then(()=>checkExisting()).then(()=>fillCatalogues());loadOrderOptions();}catch{el('access').textContent='Serveur indisponible. Rechargez la page pour réessayer.';}}
init();
