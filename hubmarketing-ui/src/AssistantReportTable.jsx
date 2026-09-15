import { useMemo, useState } from 'react';

export default function AssistantReportTable({ report, theme }) {
  const [filter, setFilter] = useState('');
  const [sort, setSort] = useState({ index: -1, direction: 1 });
  const [page, setPage] = useState(0);
  const rows = useMemo(() => {
    const normalized = value => String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    const result = (report.rows || []).filter(row => row.some(cell => normalized(cell).includes(normalized(filter))));
    if (sort.index >= 0) result.sort((a, b) => {
      const x = a[sort.index], y = b[sort.index];
      return sort.direction * (typeof x === 'number' && typeof y === 'number' ? x - y : String(x ?? '').localeCompare(String(y ?? ''), 'fr', { numeric: true }));
    });
    return result;
  }, [report.rows, filter, sort]);
  const currentPage = Math.min(page, Math.max(0, Math.ceil(rows.length / 50) - 1));
  return <div>
    <input aria-label="Filtrer les lignes du tableau" placeholder="Filtrer les lignes affichées…" value={filter} onChange={event => { setFilter(event.target.value); setPage(0); }} style={{ padding: 8, marginBottom: 8, width: '100%', boxSizing: 'border-box' }} />
    <div style={{ overflow: 'auto', maxHeight: 500, borderTop: `1px solid ${theme.border}`, marginBottom: 8 }}>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
        <thead><tr>{(report.headers || []).map((header, index) => <th key={index} aria-sort={sort.index !== index ? 'none' : sort.direction === 1 ? 'ascending' : 'descending'} style={{ textAlign: 'left', padding: 8, position: 'sticky', top: 0, background: theme.panel }}>
          <button onClick={() => { setSort({ index, direction: sort.index === index ? -sort.direction : 1 }); setPage(0); }} style={{ color: theme.ink, background: 'none', border: 0, fontWeight: 700, cursor: 'pointer' }}>{header} {sort.index === index ? sort.direction === 1 ? '↑' : '↓' : '↕'}</button>
        </th>)}</tr></thead>
        <tbody>{rows.slice(currentPage * 50, (currentPage + 1) * 50).map((row, index) => <tr key={index} style={{ borderBottom: `1px solid ${theme.border}` }}>{row.map((cell, column) => <td key={column} style={{ padding: 8, color: theme.ink, whiteSpace: 'nowrap' }}>{typeof cell === 'number' ? cell.toLocaleString('fr-FR', { maximumFractionDigits: 2 }) : String(cell ?? '—')}</td>)}</tr>)}</tbody>
      </table>
      {!rows.length && <p>Aucune ligne ne correspond.</p>}
    </div>
    <div style={{ display: 'flex', gap: 12, alignItems: 'center', fontSize: 11, marginBottom: 12 }}>
      <button disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>Précédent</button>
      <span>{rows.length} ligne(s) • Page {currentPage + 1} / {Math.max(1, Math.ceil(rows.length / 50))}</span>
      <button disabled={(currentPage + 1) * 50 >= rows.length} onClick={() => setPage(currentPage + 1)}>Suivant</button>
      <span>Copie et CSV : toutes les lignes du rapport.</span>
    </div>
  </div>;
}
