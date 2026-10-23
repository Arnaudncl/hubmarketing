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
