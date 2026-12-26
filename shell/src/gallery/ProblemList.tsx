import { saidText } from '../i18n/said.ts';
import type { LibraryProblem } from '../server/index.ts';

/** What the hub found in the files of a tile, each with its file and line; or in a look, whose person never sees its file. */
export function ProblemList({ problems, noFile = false }: { problems: readonly LibraryProblem[]; noFile?: boolean }) {
  return (
    <ul className="offer-problem-list">
      {problems.map((problem, index) => (
        <li key={`${problem.file}:${problem.line ?? ''}:${index}`} data-reason={problem.reason}>
          {!noFile && <code>{problem.line === null ? problem.file : `${problem.file}:${problem.line}`}</code>}
          {/* The hub's sentence in the page's language. */}
          <span>{saidText(problem.message, problem.messageSaid)}</span>
        </li>
      ))}
    </ul>
  );
}
