export const FAMILY_CODES = ['ARTUST','ARTVAI','DECDIV','DECBOU','DECCOUS','DECLUM','ARTSAI','ARTBUR'];
export const HEADINGS = ['AR_Ref','AF_RefFourniss','AR_Design','FA_CodeFamille','AF_CodeBarre','AF_PrixDev','QteAchat','Designation originale','Dimensions','Matiere','Total USD','Page PDF','Statut'];
export const dictionary = {'Foldable Laptop Table':'Table pliante pour ordinateur','MGO Side Table':'Table d’appoint MGO','Storage Cabinet':'Armoire de rangement','Storage Rack':'Étagère de rangement','Bedside Table':'Table de chevet','Side Table':'Table d’appoint','Console Table':'Console','Coffee Table':'Table basse','Kitchen Shelf':'Étagère de cuisine','Garment Rack':'Portant à vêtements','Shoe Cabinet':'Meuble à chaussures','Laundry Baskets':'Panier à linge','Laudry Baskets':'Panier à linge','Desk':'Bureau'};
export const normalizeRef = value => String(value ?? '').trim().toUpperCase();
// Désignations Sage (AR_Design) : majuscules sans accents, 69 caractères, comme le catalogue existant.
export const DESIGNATION_MAX = 69;
export const normalizeDesignation = value => String(value ?? '').trim().replace(/Œ/gi,'OE').replace(/Æ/gi,'AE').normalize('NFD').replace(/[̀-ͯ]/g,'').replace(/[’‘`´]/g,"'").replace(/[“”«»]/g,'"').toUpperCase().replace(/\s+/g,' ').trim().slice(0,DESIGNATION_MAX).trim();
// Désignation fournisseur réelle : « Import manuel » et « Article à identifier » ne sont que des libellés de remplacement.
export const SUPPLIER_PLACEHOLDERS = ['Import manuel','Article à identifier'];
export const supplierText = row => SUPPLIER_PLACEHOLDERS.includes(row.original) ? '' : String(row.original ?? '').trim();
// Propositions locales (sans assistant IA) : traduction du type de produit, matière et dimensions au format 60X40X75CM.
export function localSuggestions(row) {
  const original=supplierText(row);
  if(!original&&!String(row.designation||'').trim())return [];
  const type=Object.keys(dictionary).find(k=>original.toLowerCase().includes(k.toLowerCase()));
  const base=row.designation||(type?dictionary[type]:'')||original;
  const dims=String(row.dimensions||'').replace(/\s*[x*×]\s*/gi,'X').replace(/\s*cm/i,'CM').replace(/\s+/g,'');
  const mat=String(row.matiere||'').trim();
  const strip=s=>s.replace(new RegExp(String(row.dimensions||'').replace(/[.*+?^${}()|[\]\\]/g,'\\$&')||'(?!)','i'),'').replace(/\s*–\s*$/,'');
  const core=strip(base);
  return [...new Set([[core,mat,dims],[core,dims],[core,mat]].map(parts=>normalizeDesignation(parts.filter(Boolean).join(' '))).filter(s=>s.length>2))].slice(0,3);
}
// Informations libres Sage de la fiche article (cbSysLibre, F_ARTICLE), hors stocks Normandie et Magenta.
// sage : nom exact dans Sage (« NB COLIS » comporte une espace finale) ; max : longueur de la colonne ; CBM est numérique.
export const LIBRES = [
  {key:'libre_douane',sage:'DOUANE',label:'Douane',max:10,hint:/douane|hs\s*code|customs/i},
  {key:'libre_taxe',sage:'TAXE',label:'Taxe',max:10,hint:/^\s*taxe?s?\s*$|tax\b/i},
  {key:'libre_uniteColis',sage:'UNITE PAR COLIS',label:'Unité par colis',max:10,hint:/unit[ée]s?\s*par\s*colis|pcs\s*\/\s*ctn|qty\s*\/\s*ctn|per\s*carton|inner|pcb/i},
  {key:'libre_nbColis',sage:'NB COLIS ',label:'Nb colis',max:69,hint:/nb\s*colis|nbre?\s*colis|\bctns?\b|cartons?/i},
  {key:'libre_cbm',sage:'CBM',label:'CBM',number:true,hint:/\bcbm\b|\bm3\b|volume/i},
  {key:'libre_longueur',sage:'Longueur',label:'Longueur',max:69,hint:/longueur|length/i},
  {key:'libre_profondeur',sage:'Profondeur Largeur',label:'Profondeur largeur',max:69,hint:/profondeur|largeur|width|depth/i},
  {key:'libre_hauteur',sage:'Hauteur',label:'Hauteur',max:69,hint:/hauteur|height/i},
  {key:'libre_montage',sage:'Temps de montage',label:'Temps de montage',max:69,hint:/montage|assembly/i},
  {key:'libre_coloris',sage:'Coloris',label:'Coloris',max:69,hint:/coloris|colou?r|couleur/i},
];
export function newArticle(data = {}) {
  return {id:Array.from(globalThis.crypto.getRandomValues(new Uint32Array(4)),n=>n.toString(16).padStart(8,'0')).join(''),houseRef:'',ref:'',designation:'',original:'',famille:'',barcode:'',dimensions:'',matiere:'',qty:'',price:'',amount:'',page:'',...Object.fromEntries(LIBRES.map(l=>[l.key,''])),validated:false,...data};
}
// Total des lignes (quantité × prix unitaire), arrondi au centime, pour le rapprochement avec le total de la proforma.
export const linesTotal = rows => Math.round(rows.reduce((s,r)=>s+(Number(r.qty)||0)*(Number(r.price)||0),0)*100)/100;
// Rapprochement ligne à ligne avec la proforma : quantité × prix unitaire face au montant de la ligne du document (au centime).
export function lineAmountGap(row) {
  const amount=row.amount;
  if(amount===''||amount==null||!Number.isFinite(Number(amount)))return null;
  return Math.round(((Number(row.qty)||0)*(Number(row.price)||0)-Number(amount))*100)/100;
}
// gaps : calcul différent du montant proforma ; outside : lignes sans montant proforma (ajoutées à la main) alors que le document en fournit.
export function amountCheck(rows) {
  const known=rows.filter(r=>lineAmountGap(r)!==null);
  return {gaps:known.filter(r=>lineAmountGap(r)!==0),outside:known.length?rows.filter(r=>lineAmountGap(r)===null):[],known:known.length};
}
export function referenceAt(start,index) {
  const n=Number(start);
  return Number.isSafeInteger(n)&&n>0&&Number.isSafeInteger(n+index)?String(n+index):'';
}
export function articleErrors(row,rows) {
  const errors=[];
  if(!normalizeRef(row.houseRef)) errors.push('Référence article obligatoire (vérifiez le numéro de départ)');
  else if(normalizeRef(row.houseRef).length>18) errors.push('Référence article : 18 caractères maximum');
  if(rows.some(other=>other.id!==row.id&&normalizeRef(other.houseRef)===normalizeRef(row.houseRef))) errors.push('Référence article en double');
  if(!normalizeRef(row.ref)) errors.push('Référence fournisseur obligatoire');
  else if(rows.some(other=>other.id!==row.id&&normalizeRef(other.ref)===normalizeRef(row.ref))) errors.push('Référence fournisseur en double');
  if(normalizeRef(row.ref).length>18) errors.push('Référence fournisseur : 18 caractères maximum');
  if(!row.designation.trim()) errors.push('Désignation obligatoire');
  else if(row.designation.trim().length>DESIGNATION_MAX) errors.push('Désignation : 69 caractères maximum');
  if(!row.famille.trim()) errors.push('Famille Sage obligatoire');
  if(row.qty===''||!Number.isFinite(Number(row.qty))||Number(row.qty)<=0) errors.push('Quantité strictement positive obligatoire');
  if(row.price===''||!Number.isFinite(Number(row.price))||Number(row.price)<0) errors.push('Prix positif ou nul obligatoire');
  for(const l of LIBRES){const v=String(row[l.key]??'').trim();if(!v)continue;if(l.number?!Number.isFinite(Number(v.replace(',','.'))):v.length>l.max)errors.push(l.label+(l.number?' : nombre attendu':` : ${l.max} caractères maximum`));}
  return errors;
}
const libreValue=(r,l)=>{const v=String(r[l.key]??'').trim();return l.number&&v?Number(v.replace(',','.')):v;};
export function exportValues(rows) {
  return rows.map(r=>[r.houseRef,r.ref,r.designation,r.famille,r.barcode,Number(r.price),Number(r.qty),r.original,r.dimensions,r.matiere,Math.round(Number(r.qty)*Number(r.price)*100)/100,r.page,'Validé',...LIBRES.map(l=>libreValue(r,l))]);
}
HEADINGS.push(...LIBRES.map(l=>l.sage.trim()));
// Brouillon complet (validé ou non) : ces en-têtes sont reconnus à la réimport pour remplir le mapping automatiquement.
export const DRAFT_HEADINGS = ['Réf. article','Réf. fournisseur','Désignation française','Désignation fournisseur','Famille Sage','Code-barres','Dimensions','Matière','Qté','PU USD','Page PDF','Statut',...LIBRES.map(l=>l.sage.trim()),'Montant proforma USD'];
export const DRAFT_KEYS = ['houseRef','ref','designation','original','famille','barcode','dimensions','matiere','qty','price','page',null,...LIBRES.map(l=>l.key),'amount'];
export function draftValues(rows) {
  const num=v=>v===''||v==null||!Number.isFinite(Number(v))?'':Number(v);
  return rows.map(r=>[r.houseRef,r.ref,r.designation,r.original,r.famille,r.barcode,r.dimensions,r.matiere,num(r.qty),num(r.price),r.page,r.sageCreated?'Créé dans Sage':r.sageExisting?'Déjà dans Sage':r.validated&&!articleErrors(r,rows).length?'Validé':'À valider',...LIBRES.map(l=>libreValue(r,l)),num(r.amount)]);
}
export function csvCell(value) {
  let s=String(value??'');
  if(typeof value==='string'&&/^\s*[=+\-@]/.test(s)) s="'"+s;
  return '"'+s.replaceAll('"','""')+'"';
}
export function extractArticles(pages) {
  const rows=[];
  for(const {text,page} of pages) for(const line of text.split('\n')) {
    const type=Object.keys(dictionary).find(key=>line.toLowerCase().includes(key.toLowerCase()));
    const code=line.match(/\b([A-Z]{1,5}(?:-[A-Z0-9]+)*[0-9][A-Z0-9-]{3,})\b/);
    if(!code) continue;
    const dimensions=line.match(/\d+(?:[.,]\d+)?\s*[x*×]\s*\d+(?:[.,]\d+)?\s*[x*×]\s*\d+(?:[.,]\d+)?\s*cm/i)?.[0]||'';
    const prices=[...line.matchAll(/\$\s*([\d,]+\.\d{2})/g)];
    rows.push(newArticle({ref:code[1],original:type||'Article à identifier',designation:type?dictionary[type]+(dimensions?' – '+dimensions:''):'',dimensions,famille:/desk|laptop/i.test(type||'')?'ARTBUR':'',price:prices.length?Number(prices[0][1].replaceAll(',','')):'',page}));
  }
  return rows;
}
export function textLines(items) {
  const bands=[];
  for(const item of items) {
    if(!item.str?.trim()) continue;
    const y=item.transform[5];
    let band=bands.find(b=>Math.abs(b.y-y)<2);
    if(!band) {band={y,items:[]};bands.push(band);}
    band.items.push(item);
  }
  return bands.sort((a,b)=>b.y-a.y).map(b=>b.items.sort((a,c)=>a.transform[4]-c.transform[4]).map(i=>i.str).join(' ')).join('\n');
}

