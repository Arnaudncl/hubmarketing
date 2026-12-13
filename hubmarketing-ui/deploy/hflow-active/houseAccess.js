// Accès des comptes House Insight relus à chaque requête, sans modifier les comptes H-Flow autonomes.
export function createHouseAccess({baseUrl='http://127.0.0.1:4000',fetchImpl=fetch}={}) {
  return async session => {
    if(!session?.username) return session;
    const response=await fetchImpl(baseUrl.replace(/\/+$/,'')+'/api/portal/hflow-access/'+encodeURIComponent(session.username),{signal:AbortSignal.timeout(5000)});
    if(!response.ok) throw new Error('Contrôle des accès House Insight indisponible.');
    const access=await response.json();
    if(typeof access.managed!=='boolean')throw new Error('Réponse de contrôle des accès invalide.');
    if(!access.managed) return session.houseManaged ? null : session;
    if(!access.allowed || !['vendeur','dock','admin'].includes(access.role))return null;
    return {...session,houseManaged:true,role:access.role};
  };
}

// Connexion H-Flow par un compte House Insight (base de comptes unique, gérée dans House Insight > Comptes et accès).
// body = { code } (pavé du quai : le code seul identifie le compte) ou { username, password }.
// -> { ok:true, user:{ username, displayName, role } } | { ok:false, fallback:true } (compte inconnu de House Insight
//    ou House Insight injoignable : on essaie les anciens comptes H-Flow) | { ok:false, status, error }.
export function createHouseLogin({baseUrl='http://127.0.0.1:4000',fetchImpl=fetch}={}) {
  return async body => {
    let response;
    try {
      response=await fetchImpl(baseUrl.replace(/\/+$/,'')+'/api/portal/hflow-login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body||{}),signal:AbortSignal.timeout(5000)});
    } catch { return {ok:false,fallback:true}; }
    const data=await response.json().catch(()=>({}));
    if(response.ok && data?.username && ['vendeur','dock','admin'].includes(data.role)) return {ok:true,user:data};
    // Code inconnu au pavé, compte inexistant dans House Insight, ou ancienne version de House Insight (404).
    if(response.status===404 || data?.code==='NOT_LOCAL_ACCOUNT' || (body?.code && response.status===401)) return {ok:false,fallback:true};
    return {ok:false,status:response.status||401,error:data?.error||'Connexion refusée'};
  };
}
