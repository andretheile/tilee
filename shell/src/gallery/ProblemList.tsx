import { saidText } from '../i18n/said.ts';
import type { LibraryProblem } from '../server/index.ts';

/** What the hub found in the files of a tile, each with its file and line. */
export function ProblemList({ problems }: { problems: readonly LibraryProblem[] }) {
  return (
    <ul className="offer-problem-list">
      {problems.map((problem, index) => (
        <li key={`${problem.file}:${problem.line ?? ''}:${index}`} data-reason={problem.reason}>
          <code>{problem.line === null ? problem.file : `${problem.file}:${problem.line}`}</code>
          {/* The hub's sentence in the page's language. */}
          <span>{saidText(problem.message, problem.messageSaid)}</span>
        </li>
      ))}
    </ul>
  );
}
