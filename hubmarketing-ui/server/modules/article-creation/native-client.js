import {spawn} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const here=path.dirname(fileURLToPath(import.meta.url));
export function createNativeArticleClient({executable,receiptDir,timeoutMs=210000}={}) {
  const binary=executable||process.env.ARTICLE_SAGE_BRIDGE||(process.resourcesPath?path.join(process.resourcesPath,'article-bridge','HouseArticleBridge.exe'):path.resolve(here,'../../../deploy/article-creation/bridge/HouseArticleBridge.exe'));
  // onProgress : avancement réel émis par le pont sur stderr (« PROGRESS<TAB>pourcentage<TAB>libellé »).
  return (input,{onProgress}={})=>new Promise((resolve,reject)=>{
    let stdout='',stderr='',pending='',settled=false;
    const child=spawn(binary,[],{windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,...(receiptDir?{HOUSE_ARTICLE_RECEIPTS_DIR:receiptDir}:{})}});
    const finish=(error,result)=>{if(settled)return;settled=true;clearTimeout(timer);if(error)reject(error);else resolve(result);};
    const fail=message=>Object.assign(new Error(message),{uncertain:input.operation==='execute'});
    const timer=setTimeout(()=>{child.kill();finish(fail('Délai de réponse Sage dépassé. Consultez le reçu avant toute nouvelle création.'));},timeoutMs);
    child.on('error',()=>finish(fail('Adaptateur Sage natif indisponible sur le serveur.')));
    child.stdout.on('data',chunk=>{stdout+=chunk;if(stdout.length>8*1024*1024){child.kill();finish(fail('Réponse Sage trop volumineuse.'));}});
    child.stderr.on('data',chunk=>{stderr=(stderr+chunk).slice(-2000);pending+=chunk;const lines=pending.split(/\r?\n/);pending=lines.pop().slice(-2000);
      for(const line of lines){const m=/^PROGRESS\t(\d{1,3})\t(.*)$/.exec(line);if(m&&onProgress)try{onProgress({percent:Math.min(100,Number(m[1])),label:m[2].slice(0,200)});}catch{/* avancement indicatif */}}});
    child.stdin.on('error',()=>{});
    child.on('close',code=>{if(settled)return;try{const data=JSON.parse(stdout.trim());if(data.database&&data.database!==input.database)throw new Error('Base de la réponse Sage incorrecte.');finish(null,data);}catch{finish(fail(code?'Le processus Sage a échoué. Consultez le reçu de la demande.':'Réponse Sage invalide. Consultez le reçu de la demande.'));}});
    child.stdin.end(JSON.stringify(input));
  });
}
