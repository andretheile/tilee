// What stands over "there is nothing at this address": a small wall of plain tiles in which one is missing.

export function MissingTile() {
  return (
    <svg className="missing-tile" viewBox="0 0 132 88" width={132} height={88} aria-hidden="true">
      {[0, 46, 92].flatMap((x) => [0, 46].map((y) => (x === 46 && y === 46 ? <rect key={`${x} ${y}`} className="missing-tile-gap" x={x + 0.75} y={y + 0.75} width={38.5} height={40.5} rx={5} /> : <rect key={`${x} ${y}`} x={x} y={y} width={40} height={42} rx={5} />)))}
    </svg>
  );
}
