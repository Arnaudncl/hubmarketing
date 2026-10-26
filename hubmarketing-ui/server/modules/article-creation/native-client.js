import {spawn} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const here=path.dirname(fileURLToPath(import.meta.url));
export function createNativeArticleClient({executable,receiptDir,timeoutMs=210000}={}) {
  const binary=executable||process.env.ARTICLE_SAGE_BRIDGE||(process.resourcesPath?path.join(process.resourcesPath,'article-bridge','HouseArticleBridge.exe'):path.resolve(here,'../../../deploy/article-creation/bridge/HouseArticleBridge.exe'));
  return input=>new Promise((resolve,reject)=>{
    let stdout='',stderr='',settled=false;
    const child=spawn(binary,[],{windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,...(receiptDir?{HOUSE_ARTICLE_RECEIPTS_DIR:receiptDir}:{})}});
    const finish=(error,result)=>{if(settled)return;settled=true;clearTimeout(timer);if(error)reject(error);else resolve(result);};
    const fail=message=>Object.assign(new Error(message),{uncertain:input.operation==='execute'});
    const timer=setTimeout(()=>{child.kill();finish(fail('Délai de réponse Sage dépassé. Consultez le reçu avant toute nouvelle création.'));},timeoutMs);
    child.on('error',()=>finish(fail('Adaptateur Sage natif indisponible sur le serveur.')));
    child.stdout.on('data',chunk=>{stdout+=chunk;if(stdout.length>8*1024*1024){child.kill();finish(fail('Réponse Sage trop volumineuse.'));}});
    child.stderr.on('data',chunk=>{stderr=(stderr+chunk).slice(-2000);});
    child.stdin.on('error',()=>{});
    child.on('close',code=>{if(settled)return;try{const data=JSON.parse(stdout.trim());if(data.database&&data.database!==input.database)throw new Error('Base de la réponse Sage incorrecte.');finish(null,data);}catch{finish(fail(code?'Le processus Sage a échoué. Consultez le reçu de la demande.':'Réponse Sage invalide. Consultez le reçu de la demande.'));}});
    child.stdin.end(JSON.stringify(input));
  });
}
