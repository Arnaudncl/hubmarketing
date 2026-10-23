import { useState } from 'react';

export default function AccessRolesEditor({ roles, users, applications, permissions, onChange, colors }) {
  const [selected, setSelected] = useState('vendeur');
  const [error, setError] = useState('');
  const id = roles[selected] ? selected : Object.keys(roles)[0];
  const role = roles[id];
  const admin = id === 'admin';
  const used = users.filter(u => u.role === id).length;
  const input = {minHeight:36,border:'1px solid '+colors.border,borderRadius:8,padding:'6px 10px',background:'#fff',color:colors.ink,minWidth:0};
  const patch = fields => onChange({...roles,[id]:{...role,...fields}});
  function add(copy) {
    let n=1; while(roles['role_'+n]) n++;
    const next='role_'+n;
    const source=copy ? role : {permissions:[],applications:Object.fromEntries(applications.map(a=>[a.key,false])),hflowRole:'vendeur'};
    onChange({...roles,[next]:{...source,permissions:[...(source.permissions||[])],applications:{...source.applications},label:copy ? source.label+' (copie)' : 'Nouveau rôle'}});
    setSelected(next);setError('');
  }
  function remove() {
    if(used || ['admin','lecture','vendeur'].includes(id)) return;
    if(!window.confirm('Supprimer le rôle « '+role.label+' » ?'))return;
    const next={...roles};delete next[id];onChange(next);setSelected('vendeur');
  }
  function app(key, checked) {
    const p=new Set(role.permissions||[]);
    if(checked && key==='campaigns')p.add('view');
    if(checked && key==='inventory' && !['inventory.count','inventory.request','inventory.validate'].some(x=>p.has(x)))p.add('inventory.count');
    patch({applications:{...role.applications,[key]:checked},permissions:[...p]});
  }
  if(!role) return null;
  return <details style={{border:'1px solid '+colors.border,borderRadius:10,padding:12,marginBottom:14}} open>
    <summary style={{fontWeight:700,cursor:'pointer'}}>Rôles et accès aux applications</summary>
    <p style={{fontSize:12,color:colors.ivoryMuted}}>Créez un rôle, choisissez ses applications et ses actions, puis attribuez-le aux comptes. Les changements sont appliqués avec « Enregistrer ».</p>
    <div style={{display:'flex',gap:8,flexWrap:'wrap',marginBottom:10}}>
      <select aria-label="Rôle à modifier" value={id} onChange={e=>{setSelected(e.target.value);setError('');}} style={input}>{Object.entries(roles).map(([k,r])=><option key={k} value={k}>{r.label} · {users.filter(u=>u.role===k).length} compte(s)</option>)}</select>
      <button type="button" style={input} onClick={()=>add(false)}>+ Rôle</button>
      <button type="button" style={input} onClick={()=>add(true)}>Dupliquer</button>
      <button type="button" style={{...input,color:colors.red,opacity:used || ['admin','lecture','vendeur'].includes(id) ? 0.45 : 1}} disabled={!!used || ['admin','lecture','vendeur'].includes(id)} title={used ? 'Réattribuez les comptes avant de supprimer ce rôle.' : 'Les rôles de base sont conservés.'} onClick={remove}>Supprimer le rôle</button>
    </div>
    <label style={{display:'grid',gap:4,fontSize:12,maxWidth:420}}>Nom du rôle<input aria-label="Nom du rôle" maxLength={60} value={role.label||''} onChange={e=>patch({label:e.target.value})} style={input}/></label>
    <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(170px,1fr))',gap:8,margin:'12px 0'}}>
      {applications.map(a=><label key={a.key} style={{display:'flex',gap:8,alignItems:'flex-start',padding:10,border:'1px solid '+colors.border,borderRadius:8,background:role.applications?.[a.key] ? '#eef8f1' : '#fff'}}>
        <input type="checkbox" checked={admin || !!role.applications?.[a.key]} disabled={admin} onChange={e=>app(a.key,e.target.checked)}/>
        <span><b style={{fontSize:12}}>{a.label}</b><span style={{display:'block',fontSize:11,color:colors.ivoryMuted,marginTop:3}}>{a.description}</span></span>
      </label>)}
    </div>
    {!!role.applications?.hflow && <label style={{display:'grid',gap:4,fontSize:12,maxWidth:420}}>Profil dans H-Flow<select aria-label="Profil H-Flow du rôle" style={input} value={role.hflowRole||'vendeur'} disabled={admin} onChange={e=>patch({hflowRole:e.target.value})}><option value="vendeur">Vendeur</option><option value="dock">Quai / préparation</option><option value="admin">Administrateur H-Flow</option></select></label>}
    <details style={{marginTop:12}}><summary style={{fontSize:12,fontWeight:700,cursor:'pointer'}}>Actions autorisées dans les applications</summary>
      <p style={{fontSize:11,color:colors.ivoryMuted}}>L’accès à une application ouvre ses écrans. Ces droits déterminent les opérations possibles. L’administration donne tous les accès.</p>
      <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(240px,1fr))',gap:8}}>
        {permissions.filter(p=>p.key!=='hflow').map(p=><label key={p.key} style={{display:'flex',gap:7,fontSize:12}}><input type="checkbox" disabled={admin} checked={admin || (role.permissions||[]).includes(p.key)} onChange={e=>{
          const next=new Set(role.permissions||[]);if(e.target.checked)next.add(p.key);else next.delete(p.key);
          if(p.key==='admin' && e.target.checked && !window.confirm('Ce droit donne accès à toutes les applications et à la gestion des comptes. Continuer ?'))return;
          patch({permissions:[...next]});
        }}/>{p.label}</label>)}
      </div>
    </details>
    {admin && <p style={{fontSize:11,color:colors.green}}>Le rôle Administrateur conserve tous les accès.</p>}
    {!!error && <p role="alert">{error}</p>}
  </details>;
}
