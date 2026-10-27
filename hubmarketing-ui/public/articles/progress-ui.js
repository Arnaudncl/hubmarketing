// Jauge des opérations Sage : pourcentage réel envoyé par le pont (connexion, lecture des références, lignes traitées) et durée écoulée.
const duration=ms=>{const s=Math.round(ms/1000);return s<60?s+' s':Math.floor(s/60)+' min '+String(s%60).padStart(2,'0')+' s';};
export function startProgress(title,database){
  const box=document.getElementById('sageProgress'),started=Date.now();let percent=0,stopped=false;
  box.innerHTML='<div class="progress-box"><p class="progress-title"></p><div class="gauge" role="progressbar" aria-label="Avancement de l’opération Sage" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><span></span></div><p class="progress-detail"><strong>0 %</strong><span class="progress-label">En attente de Sage…</span><span class="progress-time">0 s</span></p></div>';
  box.querySelector('.progress-title').textContent=title;box.hidden=false;
  const draw=progress=>{
    if(progress){percent=Math.max(percent,Math.min(100,Number(progress.percent)||0));box.querySelector('.progress-label').textContent=progress.label||'';}
    box.querySelector('.gauge').setAttribute('aria-valuenow',percent);box.querySelector('.gauge span').style.width=percent+'%';
    box.querySelector('strong').textContent=percent+' %';box.querySelector('.progress-time').textContent=duration(Date.now()-started);
  };
  const poll=async()=>{
    let progress=null;
    try{const response=await fetch('/api/articles/progress?database='+encodeURIComponent(database),{credentials:'same-origin',cache:'no-store'});if(response.ok)progress=(await response.json()).progress;}catch{/* jauge indicative */}
    if(!stopped)draw(progress);
  };
  const timer=setInterval(poll,800);poll();
  return ()=>{stopped=true;clearInterval(timer);box.hidden=true;box.textContent='';};
}
