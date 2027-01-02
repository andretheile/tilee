// The conversations of the chat by their names, and the commands that a person types there.

/**
 * The two modes of the chat, each with its tab: the assistant (the default) talks about the user's
 * data and never commits; the builder changes widgets, layout and theme.
 */
export const CONVERSATIONS = ['assistant', 'builder'] as const;
export type ChatMode = (typeof CONVERSATIONS)[number];
export const DEFAULT_CONVERSATION: ChatMode = 'assistant';
const TILE_CONVERSATION_PATTERN = /^assistant:([a-z0-9][a-z0-9-]{0,39})$/;

/**
 * Whether this names a conversation: the board's assistant, the builder, or a tile chat (`assistant:<key>`, the tile's
 * widget, or a folder's key for the folder's chat), which is a conversation of the assistant's mode with its own messages.
 */
export function isConversation(value: unknown): value is string {
  return typeof value === 'string' && ((CONVERSATIONS as readonly string[]).includes(value) || TILE_CONVERSATION_PATTERN.test(value));
}

/** The widget of a tile chat's conversation; null for the board's assistant and the builder. */
export function tileOfConversation(conversation: string): string | null {
  return TILE_CONVERSATION_PATTERN.exec(conversation)?.[1] ?? null;
}

/** The mode of a conversation: a tile chat is the assistant's. */
export function conversationMode(conversation: string): ChatMode {
  return conversation === 'builder' ? 'builder' : 'assistant';
}

/** The chat commands the hub answers itself. */
export const CHAT_COMMANDS = [
  { name: '/model', usage: '/model <name>', text: 'Sets the model of this conversation, or shows it' },
  { name: '/effort', usage: '/effort <level>', text: 'Sets the thinking level of this conversation, or shows it' },
  { name: '/web', usage: '/web off|search|sites|open', text: 'Sets how much internet the assistant has, or shows it' },
  { name: '/new', usage: '/new', text: 'The next message starts a new conversation' },
  { name: '/stop', usage: '/stop', text: 'Stops the run that is going here' },
  { name: '/help', usage: '/help', text: 'Lists these commands' },
] as const;
