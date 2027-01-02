// The day: Today over the board, the person's routines, the rules of what must fit, what waits for the person behind the
// bell, how the hub reaches them outside the board, and the instructions that their assistant follows. The page puts it
// where it shows (page/day.tsx); no other area knows it.

export { ArrangeMorning } from './ArrangeMorning.tsx';
export { ChannelsPanel } from './ChannelsPanel.tsx';
export { uncheckedText } from './fit-words.ts';
export { FitCards, FitsPanel } from './Fits.tsx';
export { fits } from './fits.ts';
export { clockOrDay } from './notice-entries.ts';
export { keepNotices, notices } from './notices.ts';
export { NoticesBell } from './NoticesBell.tsx';
export { PlaybookBody, PlaybookDialog } from './Playbook.tsx';
export { usePlaybooks } from './playbooks.ts';
export { PlaybooksChanged, PlaybooksPanel } from './PlaybooksPanel.tsx';
export { RoutineCards } from './RoutineProposal.tsx';
export { RoutinesPanel } from './RoutinesPanel.tsx';
export { routines } from './routines.ts';
export { SurroundingsProvider, type Surroundings } from './surroundings.ts';
export { forgetThisDevice, thisDevice } from './this-device.ts';
export { TodayPart, type TodayPlace } from './Today.tsx';
export { Today, useLinesAway } from './today.ts';
export { repairRule } from './repair-rule.ts';
