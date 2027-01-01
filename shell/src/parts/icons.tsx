// Inline icons, drawn on a 16px grid. The shell loads no icon fonts or remote images.

interface IconProps {
  size?: number;
}

function Svg({ size = 16, className, children }: IconProps & { className?: string; children: React.ReactNode }) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

/** The help: a question mark in a circle. */
export const HelpIcon = (p: IconProps) => (
  <Svg {...p}>
    <circle cx="8" cy="8" r="6.25" />
    <path d="M6.2 6.3a1.85 1.85 0 1 1 2.55 1.7c-.45.2-.75.6-.75 1.1v.4M8 11.6v.05" />
  </Svg>
);

export const BackIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M10 3.5 5.5 8l4.5 4.5" />
  </Svg>
);

export const AlertIcon = (p: IconProps) => (
  <Svg {...p}>
    <circle cx="8" cy="8" r="6.25" />
    <path d="M8 4.75v3.75M8 11.1v.15" />
  </Svg>
);

export const WarningIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M7.13 2.6 1.9 11.8a1 1 0 0 0 .87 1.5h10.46a1 1 0 0 0 .87-1.5L8.87 2.6a1 1 0 0 0-1.74 0Z" />
    <path d="M8 6.25v3M8 11.2v.1" />
  </Svg>
);

export const CloseIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="m4 4 8 8M12 4l-8 8" />
  </Svg>
);

export const ReloadIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M13 8a5 5 0 1 1-1.46-3.54M13 2.75V5.5h-2.75" />
  </Svg>
);

export const HistoryIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M2.75 8a5.25 5.25 0 1 0 1.54-3.71M2.75 2.75V5.5H5.5" />
    <path d="M8 5.25V8l1.9 1.4" />
  </Svg>
);

/** An arrow that turns back: what was done is undone. */
export const UndoIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M5.5 2.75 2.75 5.5 5.5 8.25M2.75 5.5h6.5a3.9 3.9 0 0 1 0 7.8H5.5" />
  </Svg>
);

export const RefreshIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M13.25 6.25A5.3 5.3 0 0 0 3.4 4.9M2.75 9.75a5.3 5.3 0 0 0 9.85 1.35" />
    <path d="M13.25 2.75v3.5h-3.5M2.75 13.25v-3.5h3.5" />
  </Svg>
);

export const EyeIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M1.75 8S4 3.75 8 3.75 14.25 8 14.25 8 12 12.25 8 12.25 1.75 8 1.75 8Z" />
    <circle cx="8" cy="8" r="1.9" />
  </Svg>
);

export const SignOutIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M6.5 13.25H3.75a1 1 0 0 1-1-1v-8.5a1 1 0 0 1 1-1H6.5M10.5 11 13.5 8l-3-3M13.25 8H6" />
  </Svg>
);

export const CheckIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="m3.25 8.5 3 3 6.5-7" />
  </Svg>
);

export const PlugIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M5.75 2.75v2.5M10.25 2.75v2.5M4 5.25h8v2.25a4 4 0 0 1-8 0V5.25ZM8 11.5v1.75" />
  </Svg>
);

export const ShareIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M8 2.5v7.75M5.25 5.25 8 2.5l2.75 2.75M3.25 8.75v3.5a1 1 0 0 0 1 1h7.5a1 1 0 0 0 1-1v-3.5" />
  </Svg>
);

export const UsersIcon = (p: IconProps) => (
  <Svg {...p}>
    <circle cx="6.25" cy="5.5" r="2.25" />
    <path d="M2.25 13.25c.35-2.3 1.9-3.75 4-3.75s3.65 1.45 4 3.75M10.4 3.4a2.15 2.15 0 0 1 0 4.2M11.6 9.7c1.2.45 1.95 1.7 2.15 3.55" />
  </Svg>
);

/** One person: the account's own settings. */
export const UserIcon = (p: IconProps) => (
  <Svg {...p}>
    <circle cx="8" cy="5.25" r="2.75" />
    <path d="M3 13.75c.45-2.75 2.35-4.5 5-4.5s4.55 1.75 5 4.5" />
  </Svg>
);

export const GlobeIcon = (p: IconProps) => (
  <Svg {...p}>
    <circle cx="8" cy="8" r="6.25" />
    <path d="M8 1.75c-1.85 2.1-1.85 10.4 0 12.5M8 1.75c1.85 2.1 1.85 10.4 0 12.5M2 6.25h12M2 9.75h12" />
  </Svg>
);

export const LinkIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M6.9 9.1a2.75 2.75 0 0 0 3.9 0l2-2a2.75 2.75 0 0 0-3.9-3.9l-.6.6M9.1 6.9a2.75 2.75 0 0 0-3.9 0l-2 2a2.75 2.75 0 0 0 3.9 3.9l.6-.6" />
  </Svg>
);

export const CopyIcon = (p: IconProps) => (
  <Svg {...p}>
    <rect x="5.25" y="5.25" width="8" height="8" rx="1.5" />
    <path d="M10.75 5.25v-1.5a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h1.5" />
  </Svg>
);

export const TrashIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M2.75 4.25h10.5M6.25 4.25V3a.75.75 0 0 1 .75-.75h2a.75.75 0 0 1 .75.75v1.25M4.25 4.25l.6 8.6a1 1 0 0 0 1 .9h4.3a1 1 0 0 0 1-.9l.6-8.6" />
  </Svg>
);

export const PlusIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M8 3.25v9.5M3.25 8h9.5" />
  </Svg>
);

export const PencilIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M10.4 2.85a1.4 1.4 0 0 1 2 0l.75.75a1.4 1.4 0 0 1 0 2L6 12.75 2.75 13.25l.5-3.25 7.15-7.15Z" />
  </Svg>
);

export const LockIcon = (p: IconProps) => (
  <Svg {...p}>
    <rect x="3.25" y="7" width="9.5" height="6.75" rx="1.5" />
    <path d="M5.5 7V5.25a2.5 2.5 0 0 1 5 0V7" />
  </Svg>
);

/** A ring with a gap, rotated by CSS (.spin). */
export const SpinnerIcon = (p: IconProps) => (
  <Svg {...p} className="spin">
    <path d="M8 2.25a5.75 5.75 0 1 1-5.75 5.75" />
  </Svg>
);

/** Three asymmetric ceramic tiles: the kiln-accented Now bar above two honed Pinned tiles. */
export const BoardMark = ({ size = 16 }: IconProps) => (
  <svg className="board-mark-svg" width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <rect x="2.5" y="2.5" width="19" height="6.2" rx="2" fill="var(--board-accent)" />
    <rect x="2.5" y="11" width="11.2" height="10.5" rx="2" fill="currentColor" />
    <rect x="16" y="11" width="5.5" height="10.5" rx="2" fill="currentColor" opacity="0.34" />
  </svg>
);

/** Two lines: what lies beside the page on a phone. */
export const MenuIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M2.75 5.5h10.5M2.75 10.5h7" />
  </Svg>
);

/** A pencil on a sheet: a new conversation. */
export const NewTalkIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M8.25 2.75H4.5A1.75 1.75 0 0 0 2.75 4.5v7a1.75 1.75 0 0 0 1.75 1.75h7a1.75 1.75 0 0 0 1.75-1.75V7.75" />
    <path d="M6.75 9.25 7 7.5l5.1-5.1a1.06 1.06 0 0 1 1.5 1.5L8.5 9l-1.75.25Z" />
  </Svg>
);

/** A bulb: it thinks first. */
export const ThinkIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M6.25 11.25v-.9C5 9.6 4.25 8.4 4.25 6.9a3.75 3.75 0 0 1 7.5 0c0 1.5-.75 2.7-2 3.45v.9h-3.5ZM6.75 13.5h2.5" />
  </Svg>
);

/** A speech bubble: the chat. */
export const ChatIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M3.25 3.75h9.5a1 1 0 0 1 1 1v5.5a1 1 0 0 1-1 1H8.4L5.5 13.4v-2.15H3.25a1 1 0 0 1-1-1v-5.5a1 1 0 0 1 1-1Z" />
  </Svg>
);

/** An arrow up: send. */
export const SendIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M8 12.75V3.5M4.25 7.25 8 3.5l3.75 3.75" />
  </Svg>
);

/** An arrow up to a line: back to the top of the page. */
export const ToTopIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M3.5 2.75h9M8 13.25V6.25M4.75 9.5 8 6.25l3.25 3.25" />
  </Svg>
);

/** A filled square: stop. */
export const StopIcon = (p: IconProps) => (
  <Svg {...p}>
    <rect x="4.25" y="4.25" width="7.5" height="7.5" rx="1.25" fill="currentColor" stroke="none" />
  </Svg>
);

/** A box with an arrow out of it: opens in a new tab. */
export const ExternalIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M9.25 2.75h4v4M13.25 2.75 7.5 8.5M11.25 9.5v2.75a1 1 0 0 1-1 1h-6.5a1 1 0 0 1-1-1v-6.5a1 1 0 0 1 1-1H6.5" />
  </Svg>
);

/** A key: signing in. */
/** Three dots: a tile's menu. */
export const MoreIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M3.5 8h.01M8 8h.01M12.5 8h.01" strokeWidth="2.25" />
  </Svg>
);

/** An arrow down onto a line: a file to download. */
export const DownloadIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M8 2.75v7.5M4.75 7 8 10.25 11.25 7M3.25 13.25h9.5" />
  </Svg>
);

/** An arrow into a tray: data that another system pushes in. */
export const PushIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M8 2.75v6.5M5.25 6.5 8 9.25l2.75-2.75M2.75 9.75v2a1.5 1.5 0 0 0 1.5 1.5h7.5a1.5 1.5 0 0 0 1.5-1.5v-2" />
  </Svg>
);

export const KeyIcon = (p: IconProps) => (
  <Svg {...p}>
    <circle cx="5.25" cy="10.75" r="2.5" />
    <path d="M7.05 8.95 12.75 3.25M10.5 5.5l1.5 1.5M11.75 4.25 13 5.5" />
  </Svg>
);

/** A prompt in a window: an agent in the workspace. */
export const AgentIcon = (p: IconProps) => (
  <Svg {...p}>
    <rect x="2.25" y="3" width="11.5" height="10" rx="1.75" />
    <path d="m4.75 6.5 1.75 1.5-1.75 1.5M8.25 10h3" />
  </Svg>
);

/** A clock: routines, and the time zone. */
export const ClockIcon = (p: IconProps) => (
  <Svg {...p}>
    <circle cx="8" cy="8" r="5.75" />
    <path d="M8 4.75V8l2.25 1.5" />
  </Svg>
);

/** A triangle: run now. */
export const PlayIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M5 3.6v8.8a.6.6 0 0 0 .9.52l7.1-4.4a.6.6 0 0 0 0-1.04l-7.1-4.4A.6.6 0 0 0 5 3.6Z" />
  </Svg>
);

/** Two sliders: how much of something. */
export const LevelsIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M2.5 5.25h6M12 5.25h1.5M2.5 10.75H4M7.5 10.75h6" />
    <circle cx="10.25" cy="5.25" r="1.75" />
    <circle cx="5.75" cy="10.75" r="1.75" />
  </Svg>
);

/** A wrench: the builder. */
export const WrenchIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M10.1 2.6a3.25 3.25 0 0 0-3.6 4.45L2.9 10.65a1.3 1.3 0 0 0 1.84 1.84l3.6-3.6a3.25 3.25 0 0 0 4.45-3.6l-1.85 1.85-1.6-.4-.4-1.6 1.85-1.85-.69-.69Z" />
  </Svg>
);

/** Four tiles: arranging the board. */
export const ArrangeIcon = (p: IconProps) => (
  <Svg {...p}>
    <rect x="2.25" y="2.25" width="5" height="6.5" rx="1.25" />
    <rect x="8.75" y="2.25" width="5" height="3.5" rx="1.25" />
    <rect x="8.75" y="7.25" width="5" height="6.5" rx="1.25" />
    <rect x="2.25" y="10.25" width="5" height="3.5" rx="1.25" />
  </Svg>
);

/** Two corners: resizing a tile. */
export const ResizeIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M13 7.5V13H7.5M13 13 8.5 8.5M10.5 3H3v7.5" />
  </Svg>
);

/** An arrow up: a tile one place up in the column on a phone. */
export const MoveUpIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M8 13V3.5M3.75 7.75 8 3.5l4.25 4.25" />
  </Svg>
);

/** Six points: what a row is dragged by. */
export const GripIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M6 4h.01M10 4h.01M6 8h.01M10 8h.01M6 12h.01M10 12h.01" strokeWidth={2} />
  </Svg>
);

/** An arrow down: a tile one place down in the column on a phone. */
export const MoveDownIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M8 3v9.5M3.75 8.25 8 12.5l4.25-4.25" />
  </Svg>
);

/** An arrow to the right: on to the next step. */
export const ArrowIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M3 8h9.5M8.25 3.75 12.5 8l-4.25 4.25" />
  </Svg>
);

/** A chevron down: a tile collapsed to its bar or opened again (turned by board.css while collapsed). */
export const ChevronIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M4 6.25 8 10.25l4-4" />
  </Svg>
);

/** A minus in a circle: taking a tile off the board. */
export const RemoveIcon = (p: IconProps) => (
  <Svg {...p}>
    <circle cx="8" cy="8" r="5.75" />
    <path d="M5.5 8h5" />
  </Svg>
);

/** A palette: the look of the board. */
export const PaletteIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M8 2.25a5.75 5.75 0 1 0 0 11.5c.9 0 1.25-.6 1.05-1.3-.3-1 .2-1.95 1.3-1.95h1.25a2.15 2.15 0 0 0 2.15-2.15C13.75 4.85 11.2 2.25 8 2.25Z" />
    <circle cx="5.25" cy="7.25" r=".75" fill="currentColor" stroke="none" />
    <circle cx="7.5" cy="4.9" r=".75" fill="currentColor" stroke="none" />
    <circle cx="10.5" cy="5.6" r=".75" fill="currentColor" stroke="none" />
  </Svg>
);

/** A picture: the background. */
export const ImageIcon = (p: IconProps) => (
  <Svg {...p}>
    <rect x="2.25" y="3" width="11.5" height="10" rx="1.75" />
    <circle cx="5.75" cy="6.25" r="1.1" />
    <path d="m2.75 11.75 3.4-3.1 2.1 1.9 2.4-2.6 2.6 2.75" />
  </Svg>
);

/** A person's page: a card with a face and lines. */
export const PageIcon = (p: IconProps) => (
  <Svg {...p}>
    <rect x="2.25" y="2.25" width="11.5" height="11.5" rx="2.5" />
    <circle cx="6" cy="6.25" r="1.5" />
    <path d="M9 5.5h2.5M9 7.5h2.5M4.75 10.75h6.5" />
  </Svg>
);

/** A page account: a thing, not a person. */
export const FlagIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M3.5 14V2.5M3.5 3h8l-1.75 2.75L11.5 8.5h-8" />
  </Svg>
);

/** An embed tile: another site in a frame. */
export const FrameIcon = (p: IconProps) => (
  <Svg {...p}>
    <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2" />
    <path d="M1.75 5.75h12.5M4 4.25h.01M5.75 4.25h.01" />
  </Svg>
);

/** Putting a widget on one's own board. */
export const PinIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M6 2.25h4l-.5 4 2 2v1H4.5v-1l2-2-.5-4ZM8 9.25v4.5" />
  </Svg>
);

/** Switching accounts. */
export const SwitchIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M2.75 5.25h9.5l-2.5-2.5M13.25 10.75h-9.5l2.5 2.5" />
  </Svg>
);

export const DatabaseIcon = (p: IconProps) => (
  <Svg {...p}>
    <ellipse cx="8" cy="3.75" rx="5" ry="1.75" />
    <path d="M3 3.75v8.5c0 .97 2.24 1.75 5 1.75s5-.78 5-1.75v-8.5M3 8c0 .97 2.24 1.75 5 1.75S13 8.97 13 8" />
  </Svg>
);

export const JobIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M2.75 4.25h10.5M2.75 8h6.5M2.75 11.75h4" />
    <path d="M11 9.5v4.25M11 9.5l2.25 2.12M11 9.5 8.75 11.62" transform="rotate(180 11 11.62)" />
  </Svg>
);

/** A paperclip: attach files to a message. */
export const PaperclipIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M12.6 7.4 7.9 12.1a2.9 2.9 0 0 1-4.1-4.1l4.9-4.9a1.95 1.95 0 0 1 2.75 2.75L6.6 10.7a1 1 0 0 1-1.4-1.4l4.4-4.4" />
  </Svg>
);

/** A microphone: speaking instead of writing. */
export const MicrophoneIcon = (p: IconProps) => (
  <Svg {...p}>
    <rect x="5.75" y="1.75" width="4.5" height="7.5" rx="2.25" />
    <path d="M3.25 7.5a4.75 4.75 0 0 0 9.5 0M8 12.25v2" />
  </Svg>
);

/** A loudspeaker, crossed out when nothing is read aloud. */
export const SpeakerIcon = ({ off = false, ...p }: IconProps & { off?: boolean }) => (
  <Svg {...p}>
    <path d="M2.25 6.25v3.5H4.5L7.75 12.5v-9L4.5 6.25Z" />
    {off ? <path d="m10.5 6.25 3.5 3.5M14 6.25l-3.5 3.5" /> : <path d="M10.25 6.25a2.5 2.5 0 0 1 0 3.5M12.25 4.25a5.3 5.3 0 0 1 0 7.5" />}
  </Svg>
);

/** A sheet with a folded corner: a file. */
export const FileIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M9 2.25H4.75a1 1 0 0 0-1 1v9.5a1 1 0 0 0 1 1h6.5a1 1 0 0 0 1-1V5.5Z" />
    <path d="M9 2.25V5.5h3.25" />
  </Svg>
);

/** The terms of use: a sheet with a tick. */
export const TermsIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M9 2.25H4.75a1 1 0 0 0-1 1v9.5a1 1 0 0 0 1 1h6.5a1 1 0 0 0 1-1V5.5Z" />
    <path d="M9 2.25V5.5h3.25" />
    <path d="m5.75 9.75 1.5 1.5 3-3.25" />
  </Svg>
);

/** An envelope: invitations. */
export const InviteIcon = (p: IconProps) => (
  <Svg {...p}>
    <rect x="2.25" y="3.75" width="11.5" height="8.5" rx="1.5" />
    <path d="m2.75 4.75 5.25 4 5.25-4" />
  </Svg>
);

/** An at sign: an e-mail address. */
export const MailIcon = (p: IconProps) => (
  <Svg {...p}>
    <circle cx="8" cy="8" r="2.5" />
    <path d="M10.5 8v1a1.75 1.75 0 0 0 3.5 0V8a6 6 0 1 0-2.4 4.8" />
  </Svg>
);

/**
 * The gallery: a compass, for finding tiles. Squares read as ArrangeIcon at the
 * size of an icon-only header button, so the gallery has none.
 */
export const GalleryIcon = (p: IconProps) => (
  <Svg {...p}>
    <circle cx="8" cy="8" r="5.75" />
    <path d="M10.4 5.6 9.05 9.05 5.6 10.4l1.35-3.45L10.4 5.6Z" />
  </Svg>
);

export const SearchIcon = (p: IconProps) => (
  <Svg {...p}>
    <circle cx="7" cy="7" r="4.25" />
    <path d="m10.25 10.25 3 3" />
  </Svg>
);

/** A keyboard: the keyboard a frame took by itself. */
export const KeyboardIcon = (p: IconProps) => (
  <Svg {...p}>
    <rect x="1.75" y="4" width="12.5" height="8" rx="1.5" />
    <path d="M4.5 6.75h.01M7 6.75h.01M9.5 6.75h.01M12 6.75h.01M5.5 9.5h5" />
  </Svg>
);

/** A hand pressing: trying a preview of the library. */
export const TryIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M6.5 8V3.25a1.25 1.25 0 0 1 2.5 0V7.5" />
    <path d="M9 6.75a1.25 1.25 0 0 1 2.5 0v.75a1.25 1.25 0 0 1 2.5 0v2.25A4.25 4.25 0 0 1 9.75 14H8.6a4 4 0 0 1-3.03-1.39L3.2 9.86a1.2 1.2 0 0 1 1.8-1.6L6.5 9.75" />
  </Svg>
);

/** Stacked tiles: a folder. */
export const FolderIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="m8 2.5 5.5 3L8 8.5 2.5 5.5 8 2.5Z" />
    <path d="m2.5 8.5 5.5 3 5.5-3" />
    <path d="m2.5 11.25 5.5 3 5.5-3" />
  </Svg>
);

/** A cog: the settings. */
export const SettingsIcon = (p: IconProps) => (
  <Svg {...p}>
    <circle cx="8" cy="8" r="2" />
    <path d="M8 1.75v1.6M8 12.65v1.6M14.25 8h-1.6M3.35 8h-1.6M12.42 3.58l-1.13 1.13M4.71 11.29l-1.13 1.13M12.42 12.42l-1.13-1.13M4.71 4.71 3.58 3.58" />
    <circle cx="8" cy="8" r="4.6" />
  </Svg>
);

/** An arrow out of the window: an entry that leads to a page of its own. */
export const LeaveIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M5 11 11 5M6.25 5H11v4.75" />
  </Svg>
);

/** An opened tile made as large as the window: four corners pointing out. */
export const ExpandIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M2.25 6V2.25H6M10 2.25h3.75V6M13.75 10v3.75H10M6 13.75H2.25V10" />
  </Svg>
);

/** Its normal size again: four corners pointing in. */
export const ShrinkIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M6 2.25V6H2.25M13.75 6H10V2.25M10 13.75V10h3.75M2.25 10H6v3.75" />
  </Svg>
);

/** A tile's lines on the phone: a phone. */
export const PhoneIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M5.25 1.75h5.5a1 1 0 0 1 1 1v10.5a1 1 0 0 1-1 1h-5.5a1 1 0 0 1-1-1V2.75a1 1 0 0 1 1-1ZM7 12h2" />
  </Svg>
);

/** The notices: a bell. */
export const BellIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M4.25 11.25V7.5a3.75 3.75 0 0 1 7.5 0v3.75l1 1.25H3.25ZM6.6 14a1.6 1.6 0 0 0 2.8 0" />
  </Svg>
);

/** What must fit: a list, and a tick at its last line. */
export const FitsIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M2.75 4h10.5M2.75 8h5.5M2.75 12h3M8 11.25l1.9 1.9 3.6-4" />
  </Svg>
);

/** The questions of a chat: short lines with a dot before each, a list. */
export const ListIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M6 4h7.25M6 8h7.25M6 12h7.25M2.75 4h.01M2.75 8h.01M2.75 12h.01" />
  </Svg>
);
