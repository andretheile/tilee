/** A few short facts in one row, a gap between them; what is empty is left out, and so is the row when all of it is. */
export function Facts({ of, className = '' }: { of: readonly React.ReactNode[]; className?: string }) {
  const facts = of.filter(Boolean);
  if (facts.length === 0) return null;
  return (
    <span className={`facts ${className}`.trimEnd()}>
      {facts.map((fact, i) => (
        <span key={i}>{fact}</span>
      ))}
    </span>
  );
}
