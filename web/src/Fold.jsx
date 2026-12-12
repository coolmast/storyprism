// A collapsible section: the title always shows, with a count badge so a
// closed section still tells you what is inside. Open by default only when
// it already has content (or openByDefault says so).
export default function Fold({ title, count = 0, openByDefault, children, className = "" }) {
  return (
    <details className={`fold ${className}`} open={openByDefault ?? count > 0}>
      <summary className="fold-summary">
        <span className="fold-title">{title}</span>
        {count > 0 && <span className="fold-count">{count}</span>}
      </summary>
      <div className="fold-body">{children}</div>
    </details>
  );
}
