export const FAMILY_CODES = ['ARTUST','ARTVAI','DECDIV','DECBOU','DECCOUS','DECLUM','ARTSAI','ARTBUR'];
export const HEADINGS = ['AR_Ref','AF_RefFourniss','AR_Design','FA_CodeFamille','AF_CodeBarre','AF_PrixDev','QteAchat','Designation originale','Dimensions','Matiere','Total USD','Page PDF','Statut'];
export const dictionary = {'Foldable Laptop Table':'Table pliante pour ordinateur','MGO Side Table':'Table d’appoint MGO','Storage Cabinet':'Armoire de rangement','Storage Rack':'Étagère de rangement','Bedside Table':'Table de chevet','Side Table':'Table d’appoint','Console Table':'Console','Coffee Table':'Table basse','Kitchen Shelf':'Étagère de cuisine','Garment Rack':'Portant à vêtements','Shoe Cabinet':'Meuble à chaussures','Laundry Baskets':'Panier à linge','Laudry Baskets':'Panier à linge','Desk':'Bureau'};
export const normalizeRef = value => String(value ?? '').trim().toUpperCase();
export function newArticle(data = {}) {
  return {id:Array.from(globalThis.crypto.getRandomValues(new Uint32Array(4)),n=>n.toString(16).padStart(8,'0')).join(''),houseRef:'',ref:'',designation:'',original:'',famille:'',barcode:'',dimensions:'',matiere:'',qty:'',price:'',page:'',validated:false,...data};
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
  if(!row.famille.trim()) errors.push('Famille Sage obligatoire');
  if(row.qty===''||!Number.isFinite(Number(row.qty))||Number(row.qty)<=0) errors.push('Quantité strictement positive obligatoire');
  if(row.price===''||!Number.isFinite(Number(row.price))||Number(row.price)<0) errors.push('Prix positif ou nul obligatoire');
  return errors;
}
export function exportValues(rows) {
  return rows.map(r=>[r.houseRef,r.ref,r.designation,r.famille,r.barcode,Number(r.price),Number(r.qty),r.original,r.dimensions,r.matiere,Math.round(Number(r.qty)*Number(r.price)*100)/100,r.page,'Validé']);
}
// Brouillon complet (validé ou non) : ces en-têtes sont reconnus à la réimport pour remplir le mapping automatiquement.
export const DRAFT_HEADINGS = ['Réf. article','Réf. fournisseur','Désignation française','Désignation fournisseur','Famille Sage','Code-barres','Dimensions','Matière','Qté','PU USD','Page PDF','Statut'];
export const DRAFT_KEYS = ['houseRef','ref','designation','original','famille','barcode','dimensions','matiere','qty','price','page'];
export function draftValues(rows) {
  const num=v=>v===''||v==null||!Number.isFinite(Number(v))?'':Number(v);
  return rows.map(r=>[r.houseRef,r.ref,r.designation,r.original,r.famille,r.barcode,r.dimensions,r.matiere,num(r.qty),num(r.price),r.page,r.sageCreated?'Créé dans Sage':r.validated&&!articleErrors(r,rows).length?'Validé':'À valider']);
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

