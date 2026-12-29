/** Shows a camera over the whole live view, or all cameras again */
export function ExpandButton({ isExpanded, onClick, className = '' }) {
  const label = isExpanded ? 'Back to all cameras' : 'Expand';
  return (
    <button type="button" className={`${className} expand-btn`} title={label} aria-label={label} aria-pressed={isExpanded} onClick={onClick}>
      <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {isExpanded
          ? <path d="M8 3v3a2 2 0 0 1-2 2H3m18 0h-3a2 2 0 0 1-2-2V3m0 18v-3a2 2 0 0 1 2-2h3M3 16h3a2 2 0 0 1 2 2v3" />
          : <path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3" />}
      </svg>
    </button>
  );
}
