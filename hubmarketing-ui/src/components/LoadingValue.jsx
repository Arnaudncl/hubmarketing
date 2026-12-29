import "./LoadingValue.css";

// Remplace un chiffre pas encore reçu : une barre animée, jamais « 0 » ni « — », qui se liraient comme un vrai résultat.
// Prend la taille et la couleur du texte autour : utilisable sur fond clair ou foncé, dans une carte ou une phrase.
export default function LoadingValue({ width = "4.5em" }) {
  return (
    <span className="hi-loading-value" style={{ width }} title="Chargement…">
      <span className="hi-loading-value-text">Chargement…</span>
    </span>
  );
}

// Lignes d'une liste ou d'un tableau en attente.
export function LoadingRows({ rows = 3 }) {
  return (
    <div className="hi-loading-rows" role="status" aria-label="Chargement…">
      {Array.from({ length: rows }, (_, i) => <span key={i} className="hi-loading-value" style={{ width: `${100 - i * 12}%` }} />)}
    </div>
  );
}
