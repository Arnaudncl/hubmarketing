import { useState } from 'react';
import { ADM, AdmBtn, AdmCheck, AdmTabs, admInput } from './AdminUI.jsx';

// Une colonne par type d'action ; un droit qui n'entre dans aucune (transmettre, encaisser, valider…) va dans « Autres ».
const COLUMNS = [['Voir', /^Voir/], ['Créer', /^(Créer|Ajouter|Déposer|Proposer)/], ['Modifier', /^(Modifier|Saisir|Régler)/], ['Supprimer', /^(Supprimer|Retirer)/]];
const columnOf = (p) => (COLUMNS.find(([, match]) => match.test(p.action || '')) || ['Autres'])[0];
const COLUMN_NAMES = [...COLUMNS.map(([name]) => name), 'Autres'];

// Droits groupés par application puis par fonction : un tableau par application, une ligne par fonction.
function groupPermissions(permissions) {
  const groups = new Map();
  for (const p of permissions) {
    if (p.key === 'hflow') continue;
    const group = p.group || 'Droits';
    const label = p.item || p.label;
    if (!groups.has(group)) groups.set(group, new Map());
    const items = groups.get(group);
    // Section (onglet de House Store) : ligne de titre, qui porte le droit « Voir » de l'onglet.
    if (p.section && !items.has(p.section)) items.set(p.section, { label: p.section, header: true, actions: [] });
    const id = p.section && p.section !== label ? `${p.section} / ${label}` : label;
    if (!items.has(id)) items.set(id, { label, inSection: !!p.section, actions: [] });
    items.get(id).actions.push(p);
  }
  return [...groups].map(([name, items]) => ({ name, items: [...items].map(([id, item]) => ({ id, ...item })) }));
}
// Droit indispensable à un autre : sans lui, le serveur refuse l'action.
// Onglets sans case « Voir » : ils s'ouvrent avec leurs droits.
const SECTION_NOTES = { Vente: 'Onglet visible si « Créer » est coché.', Direction: 'Onglet visible dès qu’un droit est coché.' };
// Onglet masqué : ses droits restent enregistrés mais grisés, et reviennent quand il est recoché.
const DOCK_TAB = /^dock\.(?!view$)/;
const REQUIRES = { 'labels.print': 'labels.view', 'inventory.count': 'inventory.view', 'inventory.uncount': 'inventory.view', 'inventory.additions': 'inventory.view', 'sales.send': 'sales.create', 'articles.create': 'articles.prepare', 'articles.order.create': 'articles.order.prepare' };
const requiredFor = (p) => (REQUIRES[p.key] || (DOCK_TAB.test(p.key) ? 'dock.view' : '') || (p.group === 'Campagnes' && p.key !== 'view' ? 'view' : ''));

const TABS = ['stock.view', 'labels.view', 'inventory.view', 'dock.view', 'docs.view'];

const headCell = { padding: '6px 6px', fontSize: 12.5, fontWeight: 600, color: ADM.muted, textAlign: 'center' };
const bodyCell = { padding: '6px 6px', borderTop: `1px solid ${ADM.line}`, fontSize: 14, color: ADM.ink, verticalAlign: 'middle', overflowWrap: 'anywhere' };

// menuOptions : menus de House Insight [{ id, label, permission? }] (permission : la case règle ce droit du rôle) ; menusOfRole(id, role) : ceux que le rôle ouvre aujourd'hui.
export default function AccessRolesEditor({ roles, users, applications, permissions, menuOptions = [], menusOfRole = () => [], onChange }) {
  const [selected, setSelected] = useState('vendeur');
  const [tab, setTab] = useState('apps');
  const [renaming, setRenaming] = useState(false);
  const id = roles[selected] ? selected : Object.keys(roles)[0];
  const role = roles[id];
  const admin = id === 'admin';
  const used = users.filter(u => u.role === id).length;
  const locked = ['admin', 'lecture', 'vendeur'].includes(id);
  const patch = fields => onChange({ ...roles, [id]: { ...role, ...fields } });
  function add(copy) {
    let n = 1; while (roles['role_' + n]) n++;
    const next = 'role_' + n;
    const source = copy ? role : { permissions: [], applications: Object.fromEntries(applications.map(a => [a.key, false])), hflowRole: 'vendeur' };
    onChange({ ...roles, [next]: { ...source, menus: copy ? menusOfRole(id, role) : [], permissions: [...(source.permissions || [])], applications: { ...source.applications }, label: copy ? source.label + ' (copie)' : 'Nouveau rôle' } });
    setSelected(next); setRenaming(true);
  }
  function remove() {
    if (used || locked) return;
    if (!window.confirm('Supprimer le rôle « ' + role.label + ' » ?')) return;
    const next = { ...roles }; delete next[id]; onChange(next); setSelected('vendeur');
  }
  function app(key, checked) {
    const p = new Set(role.permissions || []);
    if (checked && key === 'campaigns') p.add('view');
    // House Store regroupe magasin et inventaires (partOf) : un seul accès, puis un droit par onglet.
    if (checked && key === 'store' && !TABS.some(x => p.has(x))) ['stock.view', 'docs.view'].forEach(x => p.add(x));
    if (checked && key === 'hsocial' && ![...p].some(x => x.startsWith('lagora.'))) permissions.forEach(x => x.key.startsWith('lagora.') && p.add(x.key));
    const keys = [key, ...applications.filter(a => a.partOf === key).map(a => a.key)];
    patch({ applications: { ...role.applications, ...Object.fromEntries(keys.map(k => [k, checked])) }, permissions: [...p] });
  }
  if (!role) return null;
  const granted = new Set(role.permissions || []);
  function grant(keys, checked) {
    const next = new Set(granted);
    keys.forEach(k => (checked ? next.add(k) : next.delete(k)));
    patch({ permissions: [...next] });
  }
  const menus = new Set(menusOfRole(id, role));
  const menuOn = m => (m.permission ? granted.has(m.permission) : menus.has(m.id));
  const menuRights = new Set(menuOptions.map(m => m.permission).filter(Boolean));
  const setMenus = (ids, checked) => {
    const next = new Set(menus);
    ids.forEach(m => (checked ? next.add(m) : next.delete(m)));
    patch({ menus: [...next] });
  };
  const ownMenus = users.filter(u => u.role === id && Array.isArray(u.menus));
  // Portail : les applications cochées, dans l'ordre du rôle (complet, renvoyé par le serveur).
  const portalOrder = [...new Set([...(role.portalOrder || []), ...applications.map(a => a.key)])].filter(k => k !== 'portal');
  const portalApps = portalOrder.filter(k => admin || role.applications?.[k]).map(k => applications.find(a => a.key === k)).filter(Boolean);
  const movePortalApp = (index, step) => {
    const from = portalOrder.indexOf(portalApps[index].key), to = portalOrder.indexOf(portalApps[index + step].key);
    const next = [...portalOrder];
    [next[from], next[to]] = [next[to], next[from]];
    patch({ portalOrder: next });
  };
  const card = { background: '#fff', border: `1px solid ${ADM.line}`, borderRadius: 12, padding: 18, minWidth: 0 };
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(185px,1fr) minmax(0,2.65fr)', gap: 14, alignItems: 'start' }}>
      <div style={card}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
          <span style={{ fontSize: 15.5, fontWeight: 700, color: ADM.ink }}>Rôles</span>
          <AdmBtn onClick={() => add(false)}>+ Rôle</AdmBtn>
        </div>
        <div style={{ display: 'grid', gap: 4 }}>
          {Object.entries(roles).map(([k, r]) => {
            const on = k === id;
            return (
              <button key={k} type="button" onClick={() => { setSelected(k); setRenaming(false); }} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, padding: '11px 12px', borderRadius: 8, border: 'none', background: on ? ADM.accentSoft : 'transparent', color: on ? ADM.accent : ADM.ink, fontFamily: ADM.font, fontSize: 13.5, fontWeight: on ? 700 : 400, textAlign: 'left', cursor: 'pointer' }}>
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.label || k}</span>
                {on && <span aria-hidden="true">›</span>}
              </button>
            );
          })}
        </div>
      </div>
      <div style={card}>
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 }}>
          <div style={{ minWidth: 0, flex: 1 }}>
            {renaming ? (
              <input autoFocus aria-label="Nom du rôle" maxLength={60} value={role.label || ''} onChange={e => patch({ label: e.target.value })} onBlur={() => setRenaming(false)} onKeyDown={e => { if (e.key === 'Enter') setRenaming(false); }} style={{ ...admInput, fontSize: 18, fontWeight: 700, maxWidth: 360 }} />
            ) : (
              <button type="button" onClick={() => !admin && setRenaming(true)} title={admin ? '' : 'Renommer'} style={{ border: 'none', background: 'transparent', padding: 0, fontFamily: ADM.font, fontSize: 19, fontWeight: 700, color: ADM.ink, cursor: admin ? 'default' : 'text', textAlign: 'left' }}>{role.label || id}</button>
            )}
            <div style={{ fontSize: 13, color: ADM.muted, marginTop: 8 }}>{used} compte{used > 1 ? 's' : ''} associé{used > 1 ? 's' : ''}</div>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <AdmBtn onClick={() => add(true)}>Dupliquer le rôle</AdmBtn>
            {!locked && <AdmBtn kind="danger" disabled={!!used} title={used ? 'Réattribuez les comptes avant de supprimer ce rôle.' : ''} onClick={remove}>Supprimer</AdmBtn>}
          </div>
        </div>
        <div style={{ margin: '16px 0 14px' }}>
          <AdmTabs tabs={[['apps', 'Applications'], ['actions', 'Actions autorisées']]} value={tab} onChange={setTab} />
        </div>
        {tab === 'apps' ? (
          <>
            <div style={{ fontSize: 13, color: ADM.muted, marginBottom: 14 }}>Choisissez les applications visibles pour ce rôle.</div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2,minmax(0,1fr))', gap: '8px 14px' }}>
              {applications.filter(a => !a.partOf).map(a => (
                <AdmCheck key={a.key} checked={admin || !!role.applications?.[a.key]} disabled={admin} onChange={v => app(a.key, v)} label={a.label} />
              ))}
            </div>
            {!!role.applications?.hflow && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 16, marginTop: 20 }}>
                <span style={{ fontSize: 13, fontWeight: 700, color: ADM.ink }}>Profil Retrait</span>
                <select aria-label="Profil Retrait du rôle" value={role.hflowRole || 'vendeur'} disabled={admin} onChange={e => patch({ hflowRole: e.target.value })} style={{ ...admInput, width: 180 }}>
                  <option value="vendeur">Vendeur</option>
                  <option value="dock">Quai / préparation</option>
                  <option value="admin">Administrateur Retrait</option>
                </select>
              </div>
            )}
            {portalApps.length > 1 && (
              <section aria-label="Ordre sur le portail" style={{ marginTop: 24 }}>
                <div style={{ fontSize: 14.5, fontWeight: 700, color: ADM.ink }}>Ordre sur le portail</div>
                <div style={{ fontSize: 13, color: ADM.muted, margin: '4px 0 8px' }}>La première application a la grande tuile.</div>
                <ol style={{ listStyle: 'none', margin: 0, padding: 0, maxWidth: 420 }}>
                  {portalApps.map((a, i) => (
                    <li key={a.key} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 0', borderTop: `1px solid ${ADM.line}`, fontSize: 14, color: ADM.ink }}>
                      <span style={{ width: 20, color: ADM.muted }}>{i + 1}</span>
                      <span style={{ flex: 1, minWidth: 0, fontWeight: i === 0 ? 700 : 400 }}>{a.label}</span>
                      <AdmBtn disabled={i === 0} aria-label={`Monter ${a.label}`} title="Monter" onClick={() => movePortalApp(i, -1)}>↑</AdmBtn>
                      <AdmBtn disabled={i === portalApps.length - 1} aria-label={`Descendre ${a.label}`} title="Descendre" onClick={() => movePortalApp(i, 1)}>↓</AdmBtn>
                    </li>
                  ))}
                </ol>
              </section>
            )}
          </>
        ) : (
          <>
            <div style={{ fontSize: 13, color: ADM.muted, marginBottom: 14 }}>L’accès à une application ouvre ses écrans. Ces droits déterminent les opérations possibles.</div>
            <div style={{ display: 'grid', gap: 18 }}>
              {groupPermissions(permissions.filter(p => !menuRights.has(p.key))).map(group => {
                const insight = group.name === 'House Insight' && menuOptions.length > 0;
                const keys = [...group.items.flatMap(i => i.actions.map(p => p.key)), ...(insight ? menuRights : [])];
                const all = keys.every(k => granted.has(k)) && (!insight || menuOptions.every(menuOn));
                return (
                  <section key={group.name} aria-label={group.name}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, minHeight: 32 }}>
                      <span style={{ fontSize: 14.5, fontWeight: 700, color: ADM.ink }}>{group.name}</span>
                      {!admin && !keys.includes('admin') && (
                        <button type="button" onClick={() => {
                          const next = new Set(granted);
                          keys.forEach(k => (all ? next.delete(k) : next.add(k)));
                          patch({ permissions: [...next], ...(insight ? { menus: all ? [] : menuOptions.filter(m => !m.permission).map(m => m.id) } : {}) });
                        }} aria-label={`${all ? 'Tout décocher' : 'Tout cocher'} : ${group.name}`} style={{ border: 'none', background: 'transparent', padding: '6px 0', fontFamily: ADM.font, fontSize: 13, color: ADM.accent, cursor: 'pointer' }}>{all ? 'Tout décocher' : 'Tout cocher'}</button>
                      )}
                    </div>
                    {insight && (
                      <div role="group" aria-label="Menus House Insight visibles" style={{ display: 'flex', flexWrap: 'wrap', gap: '6px 20px', padding: '9px 0', borderTop: `1px solid ${ADM.line}` }}>
                        <span style={{ flex: '1 1 190px', maxWidth: 260, fontSize: 14, color: ADM.muted }}>Menus visibles</span>
                        <div style={{ flex: '3 1 300px', display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(180px,1fr))', gap: '6px 20px' }}>
                          {menuOptions.map(m => (
                            <AdmCheck key={m.id} disabled={admin} checked={admin || menuOn(m)} label={m.label} onChange={v => (m.permission ? grant([m.permission], v) : setMenus([m.id], v))} />
                          ))}
                          {!admin && ownMenus.length > 0 && (
                            <div style={{ gridColumn: '1 / -1', fontSize: 12.5, color: ADM.muted }}>
                              Ne s’applique pas aux comptes qui ont leurs propres menus : {ownMenus.map(u => u.displayName || u.username).join(', ')}. Pour chacun, « Reprendre les menus du rôle » se trouve dans sa fiche.
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                    <div style={{ overflowX: 'auto' }}>
                      <table style={{ width: '100%', minWidth: 620, borderCollapse: 'collapse', tableLayout: 'fixed' }}>
                        <thead>
                          <tr>
                            <th scope="col" style={{ ...headCell, width: '23%', textAlign: 'left' }}>Fonction</th>
                            {COLUMN_NAMES.map(name => <th key={name} scope="col" style={{ ...headCell, ...(name === 'Autres' ? { width: '23%', textAlign: 'left' } : {}) }}>{name}</th>)}
                          </tr>
                        </thead>
                        <tbody>
                          {group.items.map(item => (
                            <tr key={item.id} style={item.header ? { background: ADM.soft } : undefined}>
                              <th scope="row" style={{ ...bodyCell, textAlign: 'left', fontWeight: item.header ? 700 : 400, ...(item.inSection ? { paddingLeft: 22 } : {}) }}>
                                {item.label}
                                {item.header && SECTION_NOTES[item.label] && <div style={{ fontSize: 12, fontWeight: 400, color: ADM.muted }}>{SECTION_NOTES[item.label]}</div>}
                              </th>
                              {COLUMN_NAMES.map(name => (
                                <td key={name} style={{ ...bodyCell, textAlign: name === 'Autres' ? 'left' : 'center' }}>
                                  {item.actions.filter(p => columnOf(p) === name).map((p, _i, cell) => {
                                    const needs = requiredFor(p);
                                    const blocked = !admin && !!needs && !granted.has(needs);
                                    const need = blocked && permissions.find(x => x.key === needs);
                                    const action = p.action || 'Autoriser';
                                    return (
                                      <label key={p.key} title={need ? `Cochez d’abord « ${need.action} » (${need.item}).` : undefined} style={{ display: 'flex', flexDirection: name === 'Autres' ? 'row' : 'column', alignItems: 'center', gap: name === 'Autres' ? 9 : 2, padding: '4px 0', opacity: blocked ? 0.5 : 1, cursor: admin || blocked ? 'default' : 'pointer' }}>
                                        <input type="checkbox" aria-label={`${item.label} : ${action}`} disabled={admin || blocked} checked={admin || granted.has(p.key)} style={{ accentColor: ADM.accent, width: 18, height: 18, margin: 0, flex: 'none' }} onChange={e => {
                                          const checked = e.target.checked;
                                          if (p.key === 'admin' && checked && !window.confirm('Ce droit donne accès à toutes les applications et à la gestion des comptes. Continuer ?')) return;
                                          grant([p.key], checked);
                                        }} />
                                        {(action !== name || cell.length > 1) && <span style={{ fontSize: name === 'Autres' ? 13.5 : 12, lineHeight: 1.3 }}>{action}</span>}
                                      </label>
                                    );
                                  })}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </section>
                );
              })}
            </div>
          </>
        )}
        {admin && <div style={{ fontSize: 12.5, color: ADM.green, marginTop: 16 }}>Le rôle Administrateur conserve tous les accès.</div>}
      </div>
    </div>
  );
}
