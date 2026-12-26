// What is in a tile, wherever it is drawn: its page in its frame, the site or the player in its place, its data and marks and
// their way to the hub, what others changed in it, what was in it before, what the assistant or its own reader would put into
// it, and its name. Every area may know it; it knows none of them.

export { ContentsChanged } from './ChatContents.tsx';
export { EmbedBody, EmbedNote } from './Embed.tsx';
export { EmbedConsentDialog } from './EmbedConsent.tsx';
export { FileReadingWindow } from './FileReading.tsx';
export { PreviewFrame } from './Preview.tsx';
export { ProposedAnswers, ProposedChanges, proposedLine, ProposedLook, ProposedThings } from './Proposed.tsx';
export { SiteBody, SiteOpenLink, siteProblems } from './Site.tsx';
export { useTileFiles } from './TileFiles.tsx';
export { FolderNewsLine, newsSwitch, tellsNews, TileNewsLine } from './TileNews.tsx';
export { type FrameExtent, WidgetFrame } from './WidgetFrame.tsx';
export { WidgetHistoryDialog } from './WidgetHistory.tsx';
export { ChangedError, type DataEntry, type DataSource, type MarkAnswer, type MarkChange, type PeopleChange, ReplacedError, type WriteHow } from './data-source.ts';
export { type FileReading, readingWords } from './file-reading.ts';
export { bodyRoom, movedByItself, useFit } from './fit.ts';
export { useLooked } from './looked.ts';
export { accountMark } from './marks.ts';
export { assistantName, boardTitle, endedSentence, endedText, endedTitle, joinAnd, nameWithout, sharedTitle, shownConnect, shownStep, shownTitle, tileNameOutside } from './names.ts';
export { TileWrites, type WriteAnswer, type WritesClient } from './writes.ts';
