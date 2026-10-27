import {newArticle,dictionary,normalizeRef,DRAFT_HEADINGS,DRAFT_KEYS,LIBRES} from './logic.js';
// Champs article proposés au mapping manuel ; GUESS_ORDER évite qu'une colonne « Code-barres » soit prise pour la référence.
export const MAPPING_FIELDS=[
  {key:'ref',label:'Référence fournisseur',required:true,hint:/\b(ref|réf|item|model|mod[eè]le|art(icle)?\s*(no|n°|code)?|sku|code)\b/i},
  {key:'original',label:'Désignation fournisseur',hint:/desc|name|product|produit|d[ée]signation|libell|^\s*title\s*$/i},
  {key:'designation',label:'Désignation française',hint:/fran[cç]ais|french|d[ée]signation\s*fr/i},
  {key:'famille',label:'Famille Sage',hint:/famil|cat[ée]g/i},
  {key:'barcode',label:'Code-barres',hint:/ean|bar\s*code|gencod|code.?barre|upc/i},
  {key:'dimensions',label:'Dimensions',hint:/dimens|size|taille|\bcm\b|^\s*specification\s*$/i},
  {key:'matiere',label:'Matière',hint:/mat[ée]ri/i},
  {key:'qty',label:'Quantité',hint:/\bq(uan)?t[éey]s?\b|quantit|\bpcs\b|\bunits?\b/i},
  {key:'price',label:'Prix unitaire USD',hint:/price|prix|\bp\.?u\b|unit|fob|usd|\$/i},
  // Montant de la ligne sur la proforma : rapprochement quantité × prix et total du document.
  {key:'amount',label:'Montant ligne USD (proforma)',hint:/amount|montant|line\s*total|total\s*(?:usd|price|prix|amount|value|ht)|^\s*total\s*$/i},
  // Jamais deviné : sans association, les références sont renumérotées +1 depuis la base choisie.
  {key:'houseRef',label:'Référence article (conserver)',hint:/(?!)/},
  // Informations libres Sage : groupe séparé dans la fenêtre de mapping.
  ...LIBRES.map(l=>({key:l.key,label:l.sage.trim(),group:'libres',number:l.number,hint:l.hint})),
];
// Fichier « Excel du brouillon » réimporté : mapping complet, sauf la référence article (renumérotée).
// Les 12 premières colonnes suffisent (brouillons exportés avant l'ajout des informations libres).
export function draftMapping(grid,headerRow){
  if(headerRow<0)return null;const titles=grid.rows[headerRow].cells.map(c=>String(c??'').trim());
  if(!DRAFT_HEADINGS.slice(0,12).every((h,i)=>titles[i]===h))return null;
  return Object.fromEntries(DRAFT_KEYS.map((k,i)=>[k,i]).filter(([k,i])=>k&&k!=='houseRef'&&titles[i]===DRAFT_HEADINGS[i]));
}
// Champs précis d'abord : « Unité par colis » ne doit pas être prise pour la quantité ou le prix unitaire.
const GUESS_ORDER=[...LIBRES.map(l=>l.key),'barcode','qty','amount','price','dimensions','matiere','famille','designation','original','ref'];
export const columnName=index=>{let s='',n=index+1;while(n>0){const m=(n-1)%26;s=String.fromCharCode(65+m)+s;n=Math.floor((n-1)/26);}return s;};
export function parseNumber(value){
  if(typeof value==='number')return Number.isFinite(value)?value:'';
  let s=String(value??'').replace(/[\s  $€]|USD|EUR/gi,'');
  if(!s)return '';
  if(s.includes(',')&&s.includes('.'))s=s.lastIndexOf(',')>s.lastIndexOf('.')?s.replaceAll('.','').replace(',','.'):s.replaceAll(',','');
  // « 1,234 » : séparateur de milliers ; « 0,125 » (CBM) reste un décimal.
  else if(/^-?[1-9]\d{0,2}(,\d{3})+$/.test(s))s=s.replaceAll(',','');
  else s=s.replace(',','.');
  const n=Number(s);return Number.isFinite(n)?n:'';
}
// PDF : chaque ligne de texte est découpée en colonnes alignées sur les positions horizontales repérées dans le document.
export function pdfGrid(pages,tolerance=8){
  const lines=[];
  for(const {page,items} of pages){
    const bands=[];
    for(const item of items){if(!String(item.str??'').trim())continue;let band=bands.find(b=>Math.abs(b.y-item.y)<2);if(!band){band={y:item.y,items:[]};bands.push(band);}band.items.push(item);}
    for(const band of bands.sort((a,b)=>b.y-a.y))lines.push({page,items:band.items.sort((a,b)=>a.x-b.x)});
  }
  const xs=lines.filter(l=>l.items.length>1).flatMap(l=>l.items.map(i=>i.x)).sort((a,b)=>a-b);
  const anchors=[];for(const x of xs)if(!anchors.length||x-anchors.at(-1).last>tolerance)anchors.push({x,last:x});else anchors.at(-1).last=x;
  if(!anchors.length)anchors.push({x:-Infinity});
  const rows=lines.map(({page,items})=>{const cells=anchors.map(()=>'');for(const item of items){let col=0;for(let i=0;i<anchors.length;i++)if(anchors[i].x<=item.x+tolerance/2)col=i;cells[col]=(cells[col]?cells[col]+' ':'')+String(item.str).trim();}return {page,cells};});
  return {columns:anchors.length,rows};
}
export function sheetGrid(matrix){
  const rows=matrix.map(cells=>({page:'',cells:Array.from(cells,c=>c instanceof Date?c.toISOString().slice(0,10):c??'')})).filter(r=>r.cells.some(c=>String(c).trim()));
  return {columns:Math.max(0,...rows.map(r=>r.cells.length)),rows};
}
export function headerLabels(grid,headerRow){
  return Array.from({length:grid.columns},(_,i)=>{const title=headerRow>=0?String(grid.rows[headerRow]?.cells[i]??'').trim():'';return columnName(i)+(title?' · '+title:'');});
}
// En-tête probable : première des 10 premières lignes contenant au moins deux intitulés reconnus.
// En-tête : ligne qui reconnaît le plus de champs parmi les 10 premières ; les longs textes (conditions, remarques) ne comptent pas.
const short=c=>String(c??'').trim().length<=40;
export function guessHeaderRow(grid){
  let best=-1,bestHits=1;
  for(let r=0;r<Math.min(10,grid.rows.length);r++){const hits=grid.rows[r].cells.filter(c=>typeof c==='string'&&short(c)&&MAPPING_FIELDS.some(f=>f.hint.test(c))).length;if(hits>bestHits){best=r;bestHits=hits;}}
  return best;
}
export function guessMapping(grid,headerRow){
  const map={},used=new Set();if(headerRow<0)return map;
  const titles=grid.rows[headerRow].cells.map(c=>String(c??''));
  for(const key of GUESS_ORDER){const field=MAPPING_FIELDS.find(f=>f.key===key);const col=titles.findIndex((t,i)=>!used.has(i)&&t.trim()&&field.hint.test(t));if(col>=0){map[key]=col;used.add(col);}}
  return map;
}
// Total annoncé par le document : dernière ligne contenant « total » (hors sous-total si un total général existe), plus grand montant lu.
// Sans ligne « Total » : montant seul dans la colonne Montant sous la dernière ligne article (proforma GDX), sinon somme de cette colonne.
export function documentTotal(grid,headerRow=-1,map={}){
  const labelled=labelledTotal(grid,headerRow);if(labelled!=null)return labelled;
  if(!Number.isInteger(map.amount)||!Number.isInteger(map.ref))return null;
  const body=grid.rows.slice(headerRow+1),hasRef=r=>String(r.cells[map.ref]??'').trim()!=='',last=body.findLastIndex(hasRef);if(last<0)return null;
  const below=body.slice(last+1).map(r=>parseNumber(r.cells[map.amount])).find(n=>n!==''&&n>0);
  const amounts=body.filter(hasRef).map(r=>parseNumber(r.cells[map.amount])).filter(n=>n!=='');
  const total=below??(amounts.length?amounts.reduce((s,n)=>s+n,0):null);
  return total==null?null:Math.round(total*100)/100;
}
function labelledTotal(grid,headerRow){
  const lines=grid.rows.slice(headerRow+1).filter(r=>r.cells.some(c=>short(c)&&/\btotal\b/i.test(String(c))));
  const pick=lines.filter(r=>!r.cells.some(c=>/sous[\s-]*total|sub[\s-]*total/i.test(String(c)))).at(-1)||lines.at(-1);
  if(!pick)return null;
  const amounts=pick.cells.flatMap(c=>typeof c==='number'?[c]:[...String(c).matchAll(/\d{1,3}(?:[   ]\d{3})+(?:[.,]\d+)?(?!\d)|\d[\d.,]*\d|\d/g)].map(m=>parseNumber(m[0]))).filter(n=>n!==''&&n>0);
  return amounts.length?Math.round(Math.max(...amounts)*100)/100:null;
}
export const mappingSignature=(grid,headerRow)=>headerRow>=0?grid.rows[headerRow].cells.map(c=>String(c??'').trim().toLowerCase()).join('|'):'';
export function translate(original){const type=Object.keys(dictionary).find(k=>String(original).toLowerCase().includes(k.toLowerCase()));return type?dictionary[type]:'';}
// Lignes retenues : référence renseignée contenant un chiffre, ou accompagnée d'un prix lisible (exclut titres et totaux).
// Brouillon réimporté (draft) : toute ligne non vide est reprise, même sans référence fournisseur.
export function applyMapping(grid,{headerRow=-1,map={},draft=false}){
  if(!Number.isInteger(map.ref))return [];
  const cell=(row,key)=>Number.isInteger(map[key])?String(row.cells[map[key]]??'').trim():'';
  const number=(row,key)=>Number.isInteger(map[key])?parseNumber(row.cells[map[key]]):'';
  const out=[];
  grid.rows.forEach((row,index)=>{
    if(index<=headerRow)return;
    const ref=normalizeRef(cell(row,'ref')),price=number(row,'price');
    if(draft?!Object.values(map).some(i=>String(row.cells[i]??'').trim()):!ref||(!/\d/.test(ref)&&price===''))return;
    const original=cell(row,'original'),dimensions=cell(row,'dimensions');
    // Colonne désignation associée : reprise telle quelle, même vide ; sinon traduction complétée des dimensions.
    const mapped=Number.isInteger(map.designation),translated=translate(original);
    const designation=mapped?cell(row,'designation'):translated&&dimensions&&!translated.includes(dimensions)?translated+' – '+dimensions:translated;
    const houseRef=normalizeRef(cell(row,'houseRef'));
    out.push(newArticle({...(houseRef?{houseRef,manualRef:true}:{}),ref,original:original||'Import manuel',designation,famille:cell(row,'famille').toUpperCase(),barcode:cell(row,'barcode'),dimensions,matiere:cell(row,'matiere'),qty:number(row,'qty'),price,amount:(a=>a===''?'':Math.round(a*100)/100)(number(row,'amount')),page:Number.isInteger(map.page)?cell(row,'page'):row.page,
      ...Object.fromEntries(LIBRES.map(l=>[l.key,l.number?number(row,l.key):cell(row,l.key)]))}));
  });
  return out;
}
