import { useEffect, useMemo, useState } from 'react';
import { ADM, AdmBtn, AdmCard, AdmField, AdmSaveBar, admInput } from './AdminUI.jsx';

// Imprimantes réseau et comptes qui les utilisent : depuis l'onglet Étiquettes, ces comptes envoient la planche
// au serveur, qui l'imprime directement (PDF en IPPS) sans fenêtre d'impression sur le téléphone.
const EMPTY = { printers: [], assignments: {} };
const newPrinter = () => ({ id: '', name: '', host: '', paper: 'A4', port: 443, _key: Math.random().toString(36).slice(2) });

export default function PrintersAdmin({ apiBase, users = [], roles = {} }) {
  const [config, setConfig] = useState(EMPTY);
  const [state, setState] = useState({ loading: true, saving: false, error: '', message: '' });
  const [dirty, setDirty] = useState(false);
  const [filter, setFilter] = useState('');
  const call = async (method = 'GET', body) => {
    const r = await fetch(`${apiBase}/inventaire/printers`, {
      method, credentials: 'include', headers: { 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `Erreur ${r.status}`);
    return j;
  };
  const apply = (j) => setConfig({ printers: (j.printers || []).map((p) => ({ ...p, _key: p.id })), assignments: j.assignments || {} });
  useEffect(() => {
    call().then((j) => { apply(j); setState((s) => ({ ...s, loading: false })); })
      .catch((e) => setState((s) => ({ ...s, loading: false, error: e.message })));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiBase]);

  const change = (next) => { setConfig(next); setDirty(true); setState((s) => ({ ...s, message: '' })); };
  const patchPrinter = (key, patch) => change({ ...config, printers: config.printers.map((p) => (p._key === key ? { ...p, ...patch } : p)) });
  const removePrinter = (key) => {
    const gone = config.printers.find((p) => p._key === key);
    const assignments = Object.fromEntries(Object.entries(config.assignments).filter(([, id]) => !gone?.id || id !== gone.id));
    change({ printers: config.printers.filter((p) => p._key !== key), assignments });
  };
  const assign = (username, id) => {
    const assignments = { ...config.assignments };
    if (id) assignments[username] = id; else delete assignments[username];
    change({ ...config, assignments });
  };
  const save = async () => {
    setState((s) => ({ ...s, saving: true, error: '', message: '' }));
    try {
      apply(await call('PUT', { printers: config.printers.map(({ id, name, host, port, paper }) => ({ id, name, host, port, paper })), assignments: config.assignments }));
      setDirty(false);
      setState((s) => ({ ...s, saving: false, message: 'Imprimantes enregistrées.' }));
    } catch (e) { setState((s) => ({ ...s, saving: false, error: e.message })); }
  };

  // Une imprimante pas encore enregistrée n'a pas d'identifiant : on la relie après l'enregistrement.
  const savedPrinters = config.printers.filter((p) => p.id);
  const accounts = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return users.filter((u) => u?.username && u.active !== false)
      .filter((u) => !q || `${u.username} ${u.displayName || ''} ${roles[u.role]?.label || ''}`.toLowerCase().includes(q))
      .sort((a, b) => String(a.displayName || a.username).localeCompare(String(b.displayName || b.username), 'fr'));
  }, [users, roles, filter]);
  const linked = Object.keys(config.assignments).length;

  if (state.loading) return <div style={{ fontSize: 13, color: ADM.muted }}>Chargement des imprimantes…</div>;
  return (
    <div style={{ display: 'grid', gap: 18 }}>
      {!!state.error && <div role="alert" style={{ fontSize: 13, color: ADM.red, background: ADM.redSoft, border: `1px solid ${ADM.redLine}`, borderRadius: 10, padding: '10px 14px' }}>{state.error}</div>}
      <AdmCard title="Imprimantes réseau" sub="Imprimantes A4 qui reçoivent les planches d’étiquettes envoyées par le serveur (adresse IP de l’imprimante, IPP sécurisé).">
        <div style={{ display: 'grid', gap: 12 }}>
          {config.printers.map((p) => (
            <div key={p._key} style={{ display: 'grid', gridTemplateColumns: 'minmax(160px,1.3fr) minmax(140px,1fr) 110px auto', gap: 10, alignItems: 'end' }}>
              <AdmField label="Nom"><input value={p.name} onChange={(e) => patchPrinter(p._key, { name: e.target.value })} placeholder="Canon magasin" style={admInput} /></AdmField>
              <AdmField label="Adresse IP"><input value={p.host} onChange={(e) => patchPrinter(p._key, { host: e.target.value.trim() })} placeholder="192.168.21.20" inputMode="decimal" style={admInput} /></AdmField>
              <AdmField label="Papier">
                <select value={p.paper} onChange={(e) => patchPrinter(p._key, { paper: e.target.value })} style={admInput}><option value="A4">A4</option><option value="A3">A3</option></select>
              </AdmField>
              <AdmBtn kind="danger" onClick={() => removePrinter(p._key)} aria-label={`Supprimer ${p.name || 'l’imprimante'}`}>Supprimer</AdmBtn>
            </div>
          ))}
          <div><AdmBtn onClick={() => change({ ...config, printers: [...config.printers, newPrinter()] })}>Ajouter une imprimante</AdmBtn></div>
        </div>
      </AdmCard>

      <AdmCard title="Comptes" sub={`${linked} compte${linked > 1 ? 's' : ''} relié${linked > 1 ? 's' : ''} à une imprimante. Sans imprimante, le compte imprime par la fenêtre d’impression de son appareil.`}>
        {!savedPrinters.length ? (
          <p style={{ margin: 0, fontSize: 13.5, color: ADM.muted }}>Ajoutez une imprimante et enregistrez pour pouvoir la relier aux comptes.</p>
        ) : (
          <div style={{ display: 'grid', gap: 10 }}>
            <input type="search" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Chercher un compte ou un rôle" aria-label="Chercher un compte" style={{ ...admInput, maxWidth: 360 }} />
            <div style={{ border: `1px solid ${ADM.line}`, borderRadius: 12, overflow: 'hidden' }}>
              {accounts.map((u, i) => (
                <div key={u.username} style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) minmax(160px,220px)', gap: 12, alignItems: 'center', padding: '8px 12px', borderTop: i ? `1px solid ${ADM.line}` : 'none', background: config.assignments[u.username] ? ADM.soft : '#fff' }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 14, fontWeight: 650, color: ADM.ink }}>{u.displayName || u.username}</div>
                    <div style={{ fontSize: 12, color: ADM.muted }}>{u.username} · {roles[u.role]?.label || u.role || '—'}</div>
                  </div>
                  <select value={config.assignments[u.username] || ''} onChange={(e) => assign(u.username, e.target.value)} aria-label={`Imprimante de ${u.displayName || u.username}`} style={admInput}>
                    <option value="">Aucune (fenêtre d’impression)</option>
                    {savedPrinters.map((p) => <option key={p.id} value={p.id}>{p.name} · {p.paper}</option>)}
                  </select>
                </div>
              ))}
              {!accounts.length && <p style={{ margin: 0, padding: 12, fontSize: 13, color: ADM.muted }}>Aucun compte trouvé.</p>}
            </div>
          </div>
        )}
      </AdmCard>

      <AdmSaveBar dirty={dirty} text={dirty ? 'Modifications non enregistrées' : (state.message || 'Les comptes reliés impriment sur leur imprimante depuis l’aperçu des étiquettes.')}>
        <AdmBtn kind="primary" onClick={save} disabled={!dirty || state.saving}>{state.saving ? 'Enregistrement…' : 'Enregistrer'}</AdmBtn>
      </AdmSaveBar>
    </div>
  );
}
