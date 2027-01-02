// The help in English. Each part is Markdown, shown through the page's renderer
// (Markdown.tsx). A button, a menu entry, a tab or a heading of the page is named by the page's own
// sentence for it, `t('…')` with the key the page uses, so that the help says what the page shows in
// both languages; the German help (de.ts here) names the same ones. What depends on the server is
// chosen by `by(fact, yes, unknown, no)`. Every sentence was checked against the product when it was
// written: a change of what a person sees changes the part that tells of it.

import { by, label as b, plain, type HelpFacts, type HelpWriter } from './writing.ts';
import { t } from '../index.ts';
import { settingsPlace as at } from '../../words/settings-place.ts';

const p = (...paragraphs: (string | false | null | undefined)[]) => paragraphs.filter(Boolean).join('\n\n');
const list = (...items: (string | false | null | undefined)[]) => items.filter(Boolean).map((item) => `- ${item}`).join('\n');
/** A heading on a part's page, with its address there (`/help/tiles#files`): the same in both languages, and never changed when its words are. */
const h = (id: string, title: string) => `# ${title} {#${id}}`;

/** Two ways or one, joined by `word`. */
const list2 = (a: string | false, c: string | false, word: string) => [a, c].filter(Boolean).join(` ${word} `);

/** When a tile's lines reach the phone: once Telegram is paired or a device allowed, as far as the page knows the server. */
function phoneWhen(f: HelpFacts): string {
  const ways = list2(
    f.telegram !== false && (f.telegram === null ? 'your server offers Telegram and you connected it' : 'you connected Telegram'),
    f.devices !== false && (f.devices === null ? 'your server offers notifications on devices and you allowed them on one' : 'you allowed notifications on a device'),
    'or',
  );
  return f.telegram === null || f.devices === null ? `If ${ways}` : `Once ${ways}`;
}

function channels(f: HelpFacts, joiner: string): string {
  const names = [f.telegram !== false && 'Telegram', f.mail !== false && 'mail'].filter(Boolean);
  return names.join(joiner);
}

export const helpEn: HelpWriter = (f) => {
  const app = f.app ? plain(f.app) : 'your server';
  const theApp = f.app ? plain(f.app) : 'this server';
  const someChannel = f.telegram !== false || f.mail !== false;
  const channelsKnown = f.telegram !== null && f.mail !== null;
  return {
    lead: `Your board${f.app ? ` on ${app}` : ''} in short. Each topic has its own page with the details.`,
    groups: { board: 'Your board', day: 'Your day and your assistant', others: 'With others', account: 'Account and server' },
    parts: {
      tiles: {
        title: 'Tiles',
        short: list(
          'A tile is an app on your board, such as a list, a calendar or the weather.',
          `${b('+')} at the top of the board adds one.`,
          `Press its title to open it. ${b(t('More'))} (…) lets you change it, share it or take it off the board.`,
          `${b(t('Undo'))} and ${b(t('History'))} bring back what was there before.`,
        ),
        body: p(
          'Your board is made of tiles. Each tile is a small app, such as a list, a calendar or the weather. Its data is on the server, so you see it on every device you sign in on.',
          h('adding', 'Adding a tile'),
          `Press ${b('+')} at the top of your board:`,
          list(
            `${b(t('Ready-made'))} opens the gallery.`,
            `${b(t('Describe it'))} opens the chat with the builder, who makes the tile you ask for.`,
            `${b(t('Shared with me'))} shows the tiles that others share with you.`,
            `${b(t('Taken off the board'))} shows your own tiles that aren’t on the board now.`,
          ),
          h('finding', 'Finding a tile'),
          `Press the name of your board at the top. ${b(t('All tiles'))} lists every tile, including those in folders. On a computer, the key \`/\` opens the same list.`,
          h('buttons', 'The buttons of a tile'),
          `On a computer, a tile’s buttons show when the pointer is over it. On a phone you always see the arrow and ${b(t('More'))} (…).`,
          list(
            `${b(t('More'))} (…) shows how current the tile is and who sees it. ${b(t('Share'))} and ${b(t('History'))} are there too. What you seldom need is under ${b(t('More…'))} at its end.`,
            `${b(t('Change this tile…'))} starts a message to the builder about this tile. You write what should be different.`,
            `${b(t('Take off the board'))} deletes nothing. ${b(t('Undo'))} puts the tile back at once. Later you find it in ${b('+')} under ${b(t('Taken off the board'))}.`,
            `To delete a tile for good, ask the builder. On a board without an AI, ${b(t('Remove'))} under ${b(t('Taken off the board'))} does it. You can still get it back for 7 days in ${b(t('History'))} with ${b(t('Bring back'))}.`,
            `The ${b(t('Push address'))} at the end of ${b(t('History'))} lets another program send data to the tile.`,
          ),
          h('cover', 'The cover and the opened tile'),
          'On the board you see a tile’s cover with what matters most. Its title opens the whole tile. Escape, the close button or the browser’s Back closes it.',
          `On a phone, a tile that doesn’t fit shows ${b(t('More'))} at its foot. On a computer, ${b(t('Full screen'))} makes an opened tile as large as the window.`,
          h('collapsing', 'Collapsing a tile'),
          `The arrow in a tile’s bar collapses it to its title and opens it again. An empty tile collapses by itself and says ${b(t('Nothing yet'))}. What you choose stays, on all your devices. You can’t change it while your AI is offline.`,
          h('offline', 'While the network is away'),
          'You can go on ticking items off without a network, such as in a shop. A line under the title says that the change is waiting. Keep the page open until the line is gone.',
          h('history', 'History and undo'),
          `${b(t('History'))} has two parts:`,
          list(
            `${b(t('Contents'))} shows what was in the tile before its last changes, and who made them. ${b(t('Put this back'))} brings it back. Only you see this. It is kept for 30 days and at most 20 changes. ${b(t('Delete earlier contents'))} deletes it sooner.`,
            `${b(t('How it is built'))} lists the saved versions of the tile. ${b(t('Restore'))} brings one back. The data in the tile stays as it is.`,
          ),
          `When your AI changed something in a tile, its answer in the chat says so. ${b(t('Undo'))} under the answer takes it back, as long as nothing else has changed the tile since. You can also ask the assistant to undo it.`,
          h('files', 'Files'),
          `Drop a file on a tile, or choose ${b(t('Add from a file…'))} in its ${b(t('More'))} menu. The tile’s chat opens with the file attached, and you send it. Some tiles know their kind of file, such as a monthly duty roster, and read it without the assistant.`,
          `A card then shows what would change, starting with what couldn’t be read for sure. ${b(t('Look#at'))} shows the tile with the change, and ${b(t('Take it over'))} adds it. ${b(t('Undo'))} takes it out again. The card waits for 14 days.`,
          h('set-up', 'Fresh data and set-up'),
          'Some tiles fetch fresh data by themselves. They say when they were last updated.',
          `Some tiles need something from you first, such as a sign-in to a service. They show their ${b(t('Set-up'))} with a button for the next step. Nothing starts until you press it. ${b(t('Show the tile'))} skips ahead, and ${b(t('Set-up'))} in the ${b(t('More'))} menu brings the steps back.`,
          h('services', 'Buttons that do something elsewhere'),
          `Some tiles have buttons that do something outside of ${theApp}, such as turning down the music in the kitchen. They only work once you allow them:`,
          list(
            `${b(t('Look and allow'))} under the tile’s title shows what the buttons may do, which addresses they reach and which of your keys they use. ${b(t('Allow'))} switches them on.`,
            'You are asked again when an action, an address or a key is added.',
            'Only you can press them. People you share the tile with don’t see them.',
            `${b(t('What its buttons may do…'))} in the ${b(t('More'))} menu shows all of it again. ${b(t('Switch the buttons off'))} is there too.`,
          ),
          h('shared', 'Tiles that others share with you'),
          `These show the owner’s name in the title bar. Press ${b(t('Press to use'))} once before you use one.`,
        ),
        clips: {
          files: {
            name: 'file',
            about:
              'A clip without sound: a spreadsheet with next month’s duties is dropped on the tile “Duty roster”. A window shows what would change. After one press, the month is in the tile.',
          },
        },
        see: ['chats', 'gallery', 'sharing', 'arranging'],
      },
      gallery: {
        title: 'The gallery',
        short: list(
          `${b('+')}, then ${b(t('Ready-made'))}, shows tiles you can add, with example data.`,
          `${b(t('Try it'))} lets you use one first. ${b(t('Add to my board'))} gives you your own copy.`,
          `Something missing? ${b('+')}, then ${b(t('Describe it'))}, has the builder make it.`,
        ),
        body: p(
          `Open the gallery with ${b(t('Ready-made'))} under ${b('+')}. Every tile there works, with made-up example data. ${b(t('Show'))} filters what you see:`,
          list(
            `${b(t('Starters'))} come with ${theApp} and need no account or key.`,
            `${b(t('From people here'))}: tiles that people on ${app} offer to each other.`,
            `${b(t('From galleries'))}: tiles by people outside this server. Each one says which gallery it comes from.`,
            `${b(t('Looks'))}: colours, corners and a font for your whole board.`,
            `${b(t('Ideas'))}: things the builder can make for you. ${b(t('Ask for this'))} puts the idea into the builder’s chat, and you send it.`,
          ),
          h('start', 'Where to start'),
          `${b(t('First steps'))} on your board asks who the board is for and what it should help with. It then suggests tiles that fit. Press one to leave it out, and add the rest with one button. They need no AI.`,
          `${b(t('Skip'))} hides this step in this browser. ${b(t('Suggest tiles'))} on an empty board brings it back, and so does the line at the top of the gallery.`,
          h('script', 'A script of your own'),
          `${b(t('Write a script'))} on the card ${b(t('A script of your own'))} puts your own script on the board. You need a title, a few lines in Python, JavaScript or shell, and how often they run. The tile shows the end of the last output, or why it failed. ${b(t('Change the script…'))} in its ${b(t('More'))} menu opens it again. Only you see the script. The card is there once your board has an AI.`,
          h('taking', 'Adding a tile from the gallery'),
          `${b(t('Try it'))} opens a tile so that you can use it first. Nothing you do there is kept. ${b(t('Add to my board'))} puts a copy on your board. ${b(t('Start from this'))} does the same and opens the builder’s chat, where you say what should change. The copy is yours and only changes when you update it.`,
          'Before you add a tile that someone else made, the page shows what you agree to:',
          list(
            'who made it, and that the tile’s page can pass on what you put into it',
            'its script in full and what it contacts, if it has one. Read it first.',
            'the packages its project installs, the hosts they may reach and what it is for. It is set up before the tile, and if one of them fails nothing is left behind.',
            `its instructions for your assistant, if it has any. Only tiles from the gallery for everyone can have them. Your assistant follows them only if you tick ${b(t('Let my assistant follow these instructions.'))}`,
          ),
          `Tiles with a script or a project need an AI on your board. Without one the card says ${b(t('Needs your AI'))}, and ${b(t('Connect your AI first'))} shows you how.`,
          h('updates', 'A newer version'),
          `When a tile you added has a newer version, its card in the gallery and its ${b(t('More'))} menu offer the update. The page first shows what changes: the tile’s page, its scripts, the keys it asks for, the sites it contacts, its project and its instructions.`,
          `The update keeps the tile’s name, place, data, keys and the people it is shared with. If you or the builder changed the tile, the update replaces those changes. You find them in its ${b(t('History'))}.`,
          h('looks', 'Looks'),
          `${b(t('Try it'))} shows a look on your own board. ${b(t('Use this look#own'))} keeps it under ${b(t('Your looks'))} in ${b(at('look'))}. When there is a newer one, its card offers ${b(t('Use version {version}', { version: 2 }))}.`,
          `To share a look of your own, open ${b(at('look'))} and press ${b(t('Share…'))} under it. Add a title and a sentence, then press ${b(t('Share it here'))}. Everyone on ${app} can then take a copy. It contains only the look and nothing from your board. ${b(t('Withdraw it'))} ends this, but existing copies stay.${f.galleryProposals === true ? ` ${b(t('Suggest it for everyone'))} suggests it for the gallery for everyone. An admin looks at it first.` : ''}`,
          h('visitors', 'Without an account'),
          `Where anyone can sign up, people without an account can look through the gallery too. ${b(t('Try the tiles'))} on the first page opens it. ${b(t('Sign up to use it'))} leads to the sign-up, and afterwards your gallery shows the tile they chose.`,
          h('offering', 'Letting others take a copy of yours'),
          `Press ${b(t('Share'))} in the tile’s ${b(t('More'))} (…), then ${b(t('Have the copy made'))} under ${b(t('Copies for others'))}. You can also ask the builder in the chat.`,
          list(
            'The builder makes a copy with made-up example data and nothing personal.',
            'You look at the copy and its files, and agree to offer it.',
            `${b(t('Offer it here'))} puts it into this server’s gallery. Everyone on ${app} can see it and take a copy. Nothing is offered before you press it.`,
          ),
          `${b(t('Withdraw'))} takes it out of the gallery. Copies that others took stay with them. When you change the tile later, ${b(t('Make a new copy'))} offers the new version. Others get it only when they say yes.`,
          f.galleryProposals === true
            ? `The third step is ${b(t('In the gallery for everyone'))}, which every server of this product can use. ${b(t('Suggest it for everyone'))} suggests exactly the copy from this server’s gallery. An admin looks at it before it leaves this server. Your username on this server is then public. The step shows where the suggestion stands, and your notifications tell you how it ended. ${b(t('Take it back'))} works until that gallery has accepted it.`
            : f.galleryProposals === false
              ? 'On this server, a copy goes no further than this server’s gallery.'
              : 'Some servers can also suggest the copy for the gallery for everyone, which every server of this product can use. An admin looks at it first. Your username on the server is then public. Once that gallery has accepted the copy, you can’t take it back.',
          f.galleryProposals !== false &&
            'If the tile runs a project that the gallery for everyone doesn’t have yet, its packages, its hosts and its purpose become public too. You are asked first.',
        ),
        clips: {
          start: {
            name: 'start',
            about:
              'A clip without sound: on a new board, two answers bring three tiles, and a look is chosen. Then an AI is connected, and the first request to it, for the weather, becomes a tile.',
          },
        },
        see: ['tiles'],
      },
      arranging: {
        title: 'Arranging the board',
        short: list(
          `${b(t('Arrange'))} in the account menu lets you move tiles and change their size.`,
          'On a phone, hold a tile and drag it, or use its two arrows.',
          `Everything is saved as you go. ${b(t('Done'))} ends it.`,
        ),
        body: p(
          `${b(t('Arrange'))} is in the account menu and in the ${b(t('More'))} (…) menu of tiles and folders. Drag a tile to move it. Drag its corner to change its size. On a touch screen, hold the tile for a moment first. The other tiles make room by themselves.`,
          `Everything is saved as you go. ${b(t('Undo'))} takes back one change after the other. ${b(t('Done'))} ends arranging. You can’t arrange while your AI is offline.`,
          h('phone', 'On a phone'),
          `On a phone, the tiles stand in one column. ${b(t('Arrange'))} shows each tile as a bar, so that you see the whole order. Hold one and drag it, or use its two arrows. The order on a wide screen stays as it is. In an open folder, ${b(t('Arrange'))} does the same with its tiles.`,
          h('mornings', 'Each morning by itself'),
          `Your board can put its tiles in the order of what matters today. ${b(at('arrange'))} creates the routine ${b(t('Morning#routine'))} for this, or lets one of your routines do it.`,
          `A line above the tiles then says which routine arranged the board. ${b(t('Use my own order'))} brings back your own order for the rest of the day, and so does arranging by hand. The next morning the routine arranges again.`,
        ),
        see: ['folders', 'keyboard'],
      },
      folders: {
        title: 'Folders',
        short: list(
          'A folder holds tiles that belong together.',
          `${b(t('Put into folder…'))} in a tile’s ${b(t('More'))} (…) puts it into one.`,
          `${b(t('Dissolve folder'))} puts all its tiles back onto the board.`,
        ),
        body: p(
          'Tiles that belong together can go into a folder, such as a family’s shopping list, chores and birthdays. Its title opens it as a page of its own. The browser’s Back or Escape leads back to the board.',
          h('moving', 'Putting tiles in and taking them out'),
          `Choose ${b(t('Put into folder…'))} in a tile’s ${b(t('More'))} (…), then a folder or ${b(t('New folder…'))}. While you arrange, you can also drag a tile onto a folder. In the folder, the tile’s ${b(t('More'))} (…) takes it out again. When the last tile goes, the folder goes too.`,
          h('menu', 'The cover and the menu of a folder'),
          `The cover shows a line of each tile. ${b(t('Show on the cover'))} in a tile’s ${b(t('More'))} (…) shows that tile instead. The folder’s own ${b(t('More'))} (…) has ${b(t('Rename…'))} and ${b(t('Dissolve folder'))}, which puts its tiles back onto the board.`,
          h('sharing', 'Sharing a folder’s tiles'),
          `${b(t('Share'))} in the folder’s ${b(t('More'))} (…) shares all of your own tiles in it at once. Tiles that others share with you stay out. When you add a tile later, the page asks whether to share it too. To stop sharing a tile, use its own ${b(t('Share'))}.`,
        ),
        see: ['arranging'],
      },
      agent: {
        title: 'Your AI',
        short: list(
          f.serverAi
            ? `${f.app ? app : 'Your board'} works with ${b('Server AI')}, the AI of this server, or with your own AI, such as Claude or ChatGPT.`
            : `${f.app ? app : 'Your board'} has no AI of its own. It works with yours, such as Claude or ChatGPT, on your own plan or key.`,
          f.serverAi
            ? `${b('Server AI')} is there by itself if your account may use it. You connect your own in ${b(at('agents'))}.`
            : `Connect it in ${b(t('First steps'))} or ${b(at('agents'))}. You sign in on the vendor’s own site.`,
          'Your AI works when you send a message or press a button, and by itself only for your routines.',
        ),
        body: p(
          f.serverAi
            ? `${f.app ? app : 'Your board'} works with ${b('Server AI')} if your account may use it, or with your own AI, such as Claude or ChatGPT. You use your own with your subscription or key.`
            : `${f.app ? app : 'Your board'} has no AI of its own. It works with yours, such as Claude or ChatGPT, with your subscription or key.`,
          'The AI is the builder and the assistant in the chat. Without one, your board has no builder, no assistant and no routines.',
          h('connecting', 'Connecting your AI'),
          `In ${b(t('First steps'))} on your board, pick the AI you already use under ${b(t('Connect your AI'))}. Then press, for example, ${b(t('Connect {agent}', { agent: 'Claude' }))}. ${by(
            f.managedOnRequest,
            'The server sets up a place for your AI, which takes about a minute. ',
            'If your AI has no place to run yet, the page says how your server offers one. ',
            f.ownComputer ? `On ${app}, your AI runs on your own computer. ${b(t('Show me the steps'))} shows how to connect it. ` : '',
          )}The sign-in then opens by itself.`,
          `${b(t('Not now'))} puts the offer away. ${b(t('First steps'))} in the account menu brings it back.`,
          `You can also open ${b(at('agents'))} and press ${b(t('Connect'))}. You sign in on the vendor’s own site, in a new tab. This board never sees your password. ${b(t('Stay signed in'))} says for how long. ${b('OpenCode')} needs a key from a provider instead, such as OpenRouter.`,
          `If several AIs are signed in, ${b(t('Chat'))} in the same place chooses the one that answers. ${b(t('Pause'))} pauses an AI, and the chat and routines wait.`,
          f.serverAi !== false && h('server-ai', 'Server AI'),
          f.serverAi !== false &&
            `${f.serverAi ? 'This server also has its own AI' : 'Some servers also have their own AI'}, ${b('Server AI')}. It needs no subscription and no sign-in. You find it in ${b(at('agents'))} if your account may use it. It answers until you connect an AI of your own. If it has several models, ${b(at('models'))} chooses one for each kind of work. The page says for each model where it runs.`,
          f.serverAi !== false &&
            list(
              'Open models run on a computer of the person who runs the server. They can read what you write. Everyone shares the model, so your answer may have to wait. It is away while that computer is off.',
              'Paid models run at the company that makes them. What you write goes there through OpenRouter. The person who runs the server pays, and you have a limit for each month.',
            ),
          f.serverAi !== false &&
            `An open model is often slower, above all at making tiles, and a small one may fail at it. If you make many tiles, connect an AI of your own.`,
          f.serverAi !== false && h('plain-chat', t('Plain chat')),
          f.serverAi !== false &&
            `If your account may use ${b('Server AI')}, the account menu also has ${b(t('Plain chat'))}. Its address is this server’s with ${b('/chat')} at the end. It is fast and can only talk. It can’t see your tiles, change anything or search the web. Only you can open your conversations, and they stay until you delete them. On a phone you can add it to the home screen as an app of its own.`,
          f.serverAi !== false &&
            `The ${b(t('Assistant'))} on your board can look things up there when you ask, such as “What did the plain chat say about the paint?”. What it reads goes to the vendor of the AI on your board.`,
          h('runs', 'When your AI works'),
          'Each time your AI works on something is a run. It uses your own plan or key. Larger models and higher thinking levels use more of it. Check the terms of your plan to see whether you may use it this way.',
          'A run starts by itself only:',
          list(
            'for a routine, at its time or when its tile asks for it and you allowed that',
            f.telegram !== false && `for a message you send your assistant on Telegram${f.telegram === null ? ', if your server offers it' : ''}`,
          ),
          'Everything else starts when you send a message or press a button. A tile that fetches fresh data doesn’t use your AI.',
          h('models', 'Model, thinking and internet'),
          `${b(t('Models'))} in the settings lets you choose the ${b(t('Model'))}, the level of ${b(t('Thinking'))} and the ${b(t('Internet'))} access. You can choose each for the builder, the assistant and routines. The builder always has internet access. In the chat, /model and /effort change them for one conversation.`,
          f.mailboxes !== false && h('mail', 'Your mail'),
          f.mailboxes === true &&
            'If your AI’s vendor can connect your mail, use that. With Claude, connect your mail and calendar at claude.ai. Allow the tools that read, and let Claude ask before sending or deleting.',
          f.mailboxes === true &&
            `For other AIs, ${b(at('mailbox'))} connects your mailbox with your provider’s server, your user name and an app password. Your assistant and its routines can then read your mail and keep files from it. They never send, move or delete anything. They read mail only while their ${b(t('Internet'))} is off or search only. Nothing a mail says is treated as an instruction.`,
          f.mailboxes === true &&
            `The password is stored only where your AI runs. Such a password could also delete and send mail or reset your other accounts. Connect a mailbox only if you trust the person who runs that place. ${b(t('Remove'))} deletes the password.`,
          f.mailboxes === null && `If your server offers it, ${b(at('mailbox'))} connects a mailbox that your assistant can read. If your AI’s vendor can connect your mail, as Claude does, use that instead.`,
        ),
        see: ['chats', 'own-computer', 'who-reads-what'],
      },
      chats: {
        title: 'The two chats',
        short: list(
          `${b(t('Assistant'))} answers questions about your day and your data.`,
          `${b(t('Builder'))} makes and changes tiles, the layout and the look.`,
          'Write as you would say it. You can attach files and pictures.',
          'You can read and correct what the assistant knows about you.',
        ),
        body: p(
          `${b(t('Chat'))} opens the chat. It has two tabs, and each is its own conversation:`,
          list(
            `${b(t('Assistant'))} answers questions about your data and your day. It doesn’t change how your tiles work.`,
            `${b(t('Builder'))} makes and changes tiles, the layout and the look.`,
          ),
          h('writing', 'Writing a message'),
          list(
            `Enter sends. Shift and Enter start a new line. ${b(t('Stop'))} stops the answer.`,
            `The paperclip (${b(t('Attach files'))}) adds files. You can also drop files on the chat or paste a picture.`,
            `To make a tile from a spreadsheet, attach the file in the ${b(t('Builder'))} chat and say what the tile is for.`,
            'Type / to see the commands.',
            `${b(t('New conversation'))} starts afresh. The earlier messages stay. Long conversations make the builder slower, so it offers a new one.`,
          ),
          'Your AI may suggest answers as buttons. A press sends the words on the button.',
          h('settings-by-asking', 'Settings in the chat'),
          `You can ask for other settings, such as “speak German” or “use a faster model”. The answer shows the change, and nothing happens until you press ${b(t('Change'))}.`,
          'If a tile needs a key, a field for it appears under the answer. Never type a password or a key into a message or a tile.',
          'You can only change sharing, internet access, apps with access and signing in yourself. The answer has a button that opens the right page.',
          `When the assistant has an idea for your board, ${b(t('Ask the builder'))} passes it on.`,
          f.voice !== false && h('speaking', 'Speaking instead of writing'),
          f.voice !== false &&
            `${f.voice ? '' : 'If your server offers it, a chat has a microphone beside its field. '}Press the microphone (${b(t('Speak'))}) and say what you want. Your message is sent when you pause. The answer is read to you, and then it is your turn again. To change your words first, press the microphone again. They then wait in the field until you press ${b(t('Send'))}.`,
          f.voice !== false &&
            `The loudspeaker (${b(t('Read answers aloud'))}) switches reading on and off. The cross (${b(t('Stop talking'))}) ends the conversation. The microphone is only on while it is your turn. It goes off when you say nothing for a while.`,
          h('tile-chats', 'The chat of a tile'),
          `A tile can have its own chat with the assistant. Open it with ${b(t('Chat'))} in the open tile, or choose the tile in the menu ${b(t('Whole board'))}. This chat has its own history and notes and is only about that tile. The tile’s routines answer there.`,
          `The chat for ${b(t('Whole board'))} can also read what each tile’s chat noted. ${b(t('Remove this tile chat'))} in the same menu deletes the chat’s messages. What the assistant noted about you stays.`,
          h('knows', 'What your assistant knows about you'),
          `${b(t('What your assistant knows'))} shows everything the assistant noted. For a tile’s chat, choose ${b(t('What “{title}” knows', { title: '…' }))} in the tile’s ${b(t('More'))} menu. You can read, change and delete all of it:`,
          list(
            `${b(t('How your assistant should be'))}: your own words, such as “be stricter with me”. They never allow the assistant more than it may do.`,
            `${b(t('To check'))}: notes that only you can decide about. Two notes may disagree, one may be out of date, or someone else may have written it. Nothing is deleted before you press.`,
            `${b(t('What your assistant noted'))}: a page for each person, place, plan, habit or topic. Each note says where it comes from and when. If a tile now says something else, ${b(t('Take it over'))} asks the assistant to correct the note, and ${b(t('The note is right'))} keeps it. ${b(t('Sort into pages'))} sorts ${b(t('Older notes'))} that have no page yet.`,
            `${b(t('Instructions from your builder'))}: what the builder wrote for the assistant, with a switch. ${b(at('playbooks'))} lists those of all your tiles.`,
          ),
          `A conversation that goes on may still remember a note you deleted. ${b(t('New conversation'))} ends that.`,
          `The tile ${b('Notebook')} shows these notes together with your own as a picture. Open it and press ${b('Graph')}. Press a name to see what it is linked with, or ${b(t('Everything at once'))}. To link two notes, write a title in double brackets, such as [[Packing list]]. Dots with a thicker line are yours. Only you see what your assistants noted, even if you share the notebook.`,
          `The tile ${b(t('Memory'))} shows the same without your own notes. Nobody else can see it. It isn’t shown in the wall mode either.`,
          'Your notes stay where your AI runs, and the server keeps no copy. Others see a note only when you show it to them (see “Sharing”). The server keeps a copy of it for that time.',
          h('earlier-versions', 'Earlier versions of your board'),
          `${b(at('history'))} lists the saved versions of your board. ${b(t('Restore'))} brings one back. The data in your tiles stays as it is.`,
        ),
        see: ['agent', 'tiles'],
      },
      now: {
        title: 'Today and routines',
        short: list(
          `${b(t('Today'))}, the first row of your board, shows what your tiles say matters now.`,
          `A routine is a task your assistant does on a schedule, such as a summary every morning: ${b(at('routines'))}.`,
          `A routine that your AI suggests runs only after you press ${b(t('Allow'))}.`,
        ),
        body: p(
          `${b(t('Today'))} is the first row of your board. Your tiles put lines there by themselves, such as a birthday tomorrow. This needs no AI. Press a line to open its tile. What is overdue comes first, then what is due today.`,
          'You, the assistant, a routine or a script can add lines too. The line then says who added it.',
          list(
            `${b(t('Hide'))} removes a line until its tile has something new to say. ${b(t('Tomorrow'))} hides it until midnight.`,
            'A round tick does the task right there, and the tile is ticked off too.',
            `${b(t('Undo'))} takes either back for some seconds.`,
          ),
          (f.telegram !== false || f.devices !== false) && h('phone', 'Today on your phone'),
          (f.telegram !== false || f.devices !== false) &&
            `${phoneWhen(f)} (see “Your account”), you can switch on ${b(t('Also send its Today lines to my phone'))} in a tile’s ${b(t('More'))} menu. Each of its lines is then sent ${list2(f.telegram !== false && 'to your Telegram chat', f.devices !== false && 'as a notification to the devices you allowed', 'and')}. At most 10 lines a day per tile and 20 in all are sent.${f.telegram === false ? '' : ' Lines with a link or an address aren’t sent to Telegram.'}`,
          h('routines', 'Routines'),
          `Open ${b(at('routines'))} and press ${b(t('New routine'))}:`,
          list(
            `${b(t('Title'))} and ${b(t('What the assistant does'))}, in your own words`,
            `${b(t('When'))}: ${b(t('At a time of day'))} on the days you choose, ${b(t('Every few minutes'))} (at least 15 apart) or ${b(t('Once a month'))}. ${b(t('Add a time'))} adds more times a day.`,
            `${b(t('Keeps a tile up to date'))}, if the routine should write into a tile`,
            `${b(t('Only tell me when there’s something to say'))}, if you don’t want a message every time`,
          ),
          `The answers appear in the assistant’s chat or in the chat of the routine’s tile. When you reply there, the next run knows it. ${b(t('Run now'))} starts a routine at once, ${b(t('Edit'))} changes it, and its switch turns it off. ${b(at('timezone'))} sets your time zone.`,
          `The routine ${b(t('Tidy notes'))} looks through your assistant’s notes once a month for ones that disagree, are out of date or are there twice. It changes nothing. You find the result under ${b(t('To check'))}. It is offered once there are more than thirty pages of notes. ${b(t('Goes through the notes'))} in a routine’s form switches this on for any routine.`,
          someChannel &&
            `A routine can also send you its result by ${channels(f, ' or ')}${channelsKnown ? '' : ', if your server offers it'} (see “Your account”).`,
          h('what-must-fit', 'What must fit'),
          `Tell your assistant a rule, such as “every match has four cars” or “nobody has two things at once”. ${b(t('Watch this'))} under its answer switches it on. The rule is then checked without an AI whenever one of its tiles changes, and at midnight. What doesn’t fit appears in ${b(t('Today'))}, for you only. ${b(at('fits'))} lists your rules.`,
          'A missing entry is only noticed if the rule asks for each day, such as “every weekday somebody collects”.',
          h('asks-first', 'What asks you first'),
          'Nothing that acts by itself starts before you allow it. You are asked:',
          list(
            `when the builder or the assistant creates or changes a routine. You see its time and its whole task, with ${b(t('Allow'))} or ${b(t('Change'))}, and ${b(t('Discard'))}.`,
            'when a routine wants to write into a tile or send its result outside the board',
            'when a tile wants to start its routine',
            'when the builder wants to start a job of a tile',
          ),
        ),
        see: ['agent'],
      },
      notices: {
        title: 'Notifications',
        short: list(
          'The bell shows what waits for you, what is broken and what is new.',
          'Each entry has a button that does the thing or opens the place for it.',
        ),
        body: p(
          `The bell at the top of your board opens ${b(t('Notifications'))}. A number says how many things wait for you. A dot says that something is new, and a red one that something is broken.${f.devices === false ? '' : ' The board’s icon on your phone shows the number too, where the phone can (see “Your account”).'}`,
          list(
            `${b(t('Waiting for you'))}: what only you can decide, such as a question, a suggested routine or a sign-in to your AI that ends soon.`,
            `${b(t('Problems'))}: what is broken, such as a tile’s refresh, a routine or an AI that is offline. If a script keeps failing, ${b(t('Have it repaired'))} writes the request to your builder, and you send it.`,
            `${b(t('New'))}: what happened, such as a tile someone shares with you, a newer version or a finished job.`,
            `${b(t('For the admin'))}: only for the server’s admins.`,
          ),
          `New entries count as seen once you have looked at them, and go after 30 days. × removes an entry. ${b(t('Clear all'))} removes all new entries and problems. A problem comes back when it happens again. What waits for your answer stays until you answer.`,
          `A tile with a problem has a small mark in its title bar, which opens ${b(t('Notifications'))}.`,
        ),
        see: ['now', 'sharing'],
      },
      sharing: {
        title: 'Sharing',
        short: list(
          `${b(t('Share'))} in a tile’s ${b(t('More'))} (…) shares that tile, and nothing else of your board.`,
          `You choose with whom, and what they may do: ${b(t('Can look'))} or ${b(t('Can tick and add'))}.`,
          `${b(t('Create public link'))} makes an address that anyone can open.`,
          by(
            f.pages,
            `${b(at('page'))} gives you a page of your own that anyone can see.`,
            `If your server offers it, ${b(at('page'))} gives you a page of your own that anyone can see.`,
            '',
          ),
        ),
        body: p(
          `Press ${b(t('Share'))} in a tile’s ${b(t('More'))} (…). Under ${b(t('People'))}, type a name or username and choose ${b(t('Can look'))} or ${b(t('Can tick and add'))}. The field suggests people you already share with. For anyone else you need their exact username. Under ${b(t('Lists'))} you find your lists and ${b(t('Everyone on this server'))}.`,
          `To write notes together, add ${b('Shared notebook')} from ${b(t('Ready-made'))} and share it. Your own ${b('Notebook')} stays private.`,
          h('lists', 'Lists'),
          `A list is a group of people, such as your family. Open ${b(at('lists'))}, give the list a name and press ${b(t('Create list'))}. Only you see its name and who is on it. You also see there who shares with you. ${b(t('Leave'))} ends that.`,
          h('public-link', 'A public link'),
          `${b(t('Create public link'))} makes an address that anyone can open without signing in. They see the tile and your name, but can’t change anything. ${b(t('Revoke'))} ends the link at once.`,
          f.pages !== false && h('page', 'A page of your own'),
          by(
            f.pages,
            `${b(t('Show my page'))} in ${b(at('page'))} switches your own page on. Its address ends with your username, so your username and your name are public. To put a tile there, tick ${b(t('On my page'))} under ${b(t('Your page'))} when you share it. Anyone can see it, and nobody can change it. While you arrange, ${b(t('Page'))} arranges your page instead of your board.`,
            `If your server offers pages, ${b(t('Show my page'))} in ${b(at('page'))} switches your own page on. ${b(t('On my page'))} under ${b(t('Your page'))} in a tile’s share dialog puts the tile there for anyone to see.`,
            '',
          ),
          h('others', 'What the others see and change'),
          `The others see the tile with its current data, and nothing else of your board. With ${b(t('Can tick and add'))} they can change what is in the tile. Their name shows with their change. They can’t change the tile itself.`,
          `When others changed something since you last looked, a line under the title says so, such as “Mira added 3 things”. Nobody learns when you looked. ${b(t('Say what others changed'))} in the tile’s ${b(t('More'))} (…) switches the line off.`,
          `Some tiles can show people’s names. Switch on ${b(t('This tile can show names'))} in the share dialog. Each person is then asked once, and ${b(t('Show my name'))} is their yes.`,
          h('asking', 'Asking the others'),
          `${b(t('Ask the others…'))} in a tile’s ${b(t('More'))} (…) asks the people you share it with, such as “Who can drive on Saturday?”. They see the question at the tile and in ${b(t('Notifications'))}${f.telegram === false ? '' : ', and in Telegram if they connected it'}. One press answers it. If someone doesn’t answer, they are reminded once.`,
          'You can also tell your assistant what you want to ask. You then see the question with every name, and press the button to send it.',
          `You see who answered what. The others only see how many answered. Some tiles also show names, if people agreed to it. You get a message when it is settled or the time is up. If you don’t want such questions, press ${b(t('No more questions…'))}. ${b(at('people'))} brings them back.`,
          h('wishes', 'Requesting a change'),
          `People you share a tile with can request a change, such as “Show who has the key”. They choose ${b(t('Request a change…'))} in the tile’s ${b(t('More'))} (…). Only you see the request, at the tile and in ${b(t('Notifications'))}. ${b(t('Have it built'))} gives it to your builder. ${b(t('Not now'))} tells them that you won’t do it now.`,
          `At first only you see the new version. Try it, and tell the builder what should be different. ${b(t('Give it to everyone'))} then gives it to all the others. ${b(t('Take it back'))} brings the earlier version back.`,
          f.otherServers !== false && h('other-servers', 'Somebody on another server'),
          f.otherServers !== false &&
            `${f.otherServers ? 'You can' : 'If your server offers it, you can'} also share a tile with somebody on another Tilee server. Type their full address, such as mira@mira.example, into the same field. They find it under their name in their account menu. They can only look. Nothing is shared before you press ${b(t('Yes, share it'))}. Only confirm this on your own server.`,
          f.otherServers !== false &&
            list(
              `The person who runs the other server can read the tile too. ${b(t('unproven'))} means that the server can’t prove that it runs an unchanged Tilee. Only share there what you would also tell that person.`,
              'The cross beside their address ends it. Their server is told to delete its copy. What they have seen, they have seen.',
              `What people on other servers offer you waits under ${b(t('Shared with me'))}. Press ${b(t('Take it'))} or ${b(t('No, thanks'))}. Anyone can use any name there, so check the address.`,
              `${b(at('lists'))} shows for a year what you shared and took, under ${b(t('With other servers'))}.`,
            ),
          h('shared-with-you', 'Tiles that others share with you'),
          `You find them under ${b(t('Shared with me'))} in ${b('+')}. ${b(t('Put on my board'))} adds one to your board. It stays theirs and changes when they change it. ${b(t('View only'))} means that you can’t change anything in it. When they stop sharing it, ${b(t('Take it off my board'))} removes it.`,
          h('notes', 'Showing notes to somebody'),
          `You can show single notes of your assistant to someone, such as the time of the train but not the present in the cellar. Choose ${b(t('Show this page…'))} on a page under ${b(t('What your assistant noted'))} or in the graph of your notebook. Tick the notes and check how the page will look to them. ${b(t('Stop showing'))} beside a note ends it.`,
          list(
            'They also see the page’s title and first words.',
            'What your assistant adds later stays yours until you show it. A link to a page they can’t see is left out.',
            `What you correct yourself, they see at once. What your assistant changes waits under ${b(t('To check'))} until you allow it.`,
            `They can only look. They are asked once in ${b(t('Notifications'))} and can say no.`,
            'The server keeps a copy of what you show and deletes it when you stop. What they noted from it stays with them.',
          ),
          `What others show you is in the graph of your notebook, in a field with their name. ${b(t('The same as one of my pages…'))} links a page of theirs with one of yours. Only you see that link. ${b(t('Shared with me'))} also lists what others show you, and what you show to whom.`,
          h('stopping', 'To stop sharing'),
          `In the share dialog, press the cross beside a person. For a list or everyone${f.pages === false ? '' : `, or for ${b(t('On my page'))}`}, take the tick away. ${b(t('Revoke'))} ends the public link.`,
        ),
        see: ['who-reads-what'],
      },
      look: {
        title: 'The look and the language',
        short: list(
          `${b(at('look'))}: seven looks, light or dark, the colours of your tiles, the text size and your own background picture.`,
          `${b(at('language'))} switches between English and German.`,
        ),
        body: p(
          `Choose a look in ${b(at('look'))}. Your board shows it at once, and ${b(t('Use this look#own'))} keeps it. ${b(t('Back'))} leads back. All other changes are saved at once. You can’t change the look while your AI is offline.`,
          list(
            `${b(t('Light or dark'))}: ${b(t('Automatic'))} follows your device.`,
            `${b(t('Choose a look'))}: ${b(t('Coloured tiles'))}, ${b(t('Calm'))}, ${b(t('Glazed tiles'))}, ${b(t('Tear-off calendar'))}, ${b(t('One line each'))}, ${b(t('Terminal'))} or ${b(t('Contrast'))}.`,
            `${b(t('Colours of the tiles'))}, in the look ${b(t('Coloured tiles'))}: choose one of six mixes, or press a colour to change it. ${b(t('The colour of each tile'))} says which tile has which. ${b(t('Mix them anew'))} gives all tiles new colours, and ${b(t('Original colours'))} takes that back. A tile’s own menu has ${b(t('Colour…'))} too.`,
            `${b(t('Your looks'))}: looks made for you. Tell the builder what your board should look like, such as an old cookbook or a comic. ${b(t('Try it'))} under the answer shows it on your board. ${b(t('Share…'))} lets others have it too.`,
            `${b(t('Adjust “{look}”', { look: t('Calm') }))}: small changes to the look you chose. ${b(t('Undo the adjustments'))} takes them back.`,
            `${b(t('Advanced looks'))}: edges, shadows, titles, buttons and your own CSS. CSS can hide things you need, and an update may break it. Nobody else gets it, and a look with CSS can’t be shared.`,
            `${b(t('Text size'))} and ${b(t('Spacing'))}, for every look that has them.`,
            `${b(t('Background'))}: none, a gradient or ${b(t('Your picture'))}. ${b(t('Upload a picture'))} takes PNG, JPEG or WebP up to 5 MB.`,
            `${b(t('Back to the defaults'))} brings the standard look back. Your picture stays until you remove it.`,
          ),
          by(
            f.pages,
            `Nobody else sees your picture, unless you show it on your page (${b(at('page'))}).`,
            'Nobody else sees your picture, unless your server offers pages and you show it on yours.',
            'Nobody else sees your picture.',
          ),
          `On a new board, ${b(t('First steps'))} asks once which look you like. Press one to see it, and keep it with ${b(t('Use this look'))}.`,
          h('language', 'The language'),
          `${b(at('language'))} switches between English and German on all your devices. Your AI then answers in that language too. Before you sign in, use the link at the foot of the page.`,
        ),
      },
      wall: {
        title: 'A tablet on the wall',
        short: list(
          'An old tablet in the kitchen can show a board all day, with nothing but its tiles.',
          'Give it an account of its own, and share the tiles with that account.',
          `On the tablet, press ${b(t('Start wall mode'))} in ${b(at('look'))}.`,
        ),
        body: p(
          'In the wall mode, a tablet shows only the tiles. It needs Safari 16.4, Chrome 111, Firefox 121 or newer.',
          h('set-up', 'Setting it up'),
          list(
            'Make a second account for the tablet, such as “kitchen”. Anyone in front of the tablet can use its account, so don’t use your own.',
            `In your own account, put it on a list (${b(at('lists'))}) and share the tiles with the list. Choose ${b(t('Can tick and add'))} for a shopping list, and ${b(t('Can look'))} for the rest.`,
            `Sign in on the tablet with the second account. ${b(t('Shared with me'))} and ${b(t('Put on my board'))} add each tile, and ${b(t('Arrange'))} moves them.`,
            `Press ${b(t('Start wall mode'))} in ${b(at('look'))}, or add \`?wall=1\` to your board’s address.`,
            `For an old and slow tablet, first choose ${b(t('Lite'))} under ${b(t('Drawing'))} there. Use only as many tiles as fit on the screen.`,
            'Add the page to the home screen from the browser’s menu and open it there, to hide the browser’s bars. On an iPad, sign in and start the wall mode there once more.',
          ),
          `Shared tiles need one press before the first tick (${b(t('Press to use'))}).`,
          'To show only some tiles, put them into a folder, open it and add `?wall=1` to its address.',
          h('leaving', 'Leaving the wall mode'),
          `Press the screen, then the button that appears in the corner. It has ${b(t('Leave wall mode'))}, and ${b(t('Full screen'))} where the browser allows it. With a keyboard, press Tab.`,
          h('night', 'At night, and without a connection'),
          `${b(t('Black at night'))} makes the page black between two times. A touch shows the board for a minute. The screen’s light stays on.`,
          'The page keeps the screen awake if the browser allows it. If not, switch off the automatic lock in the tablet’s own settings. On an iPad this needs iPadOS 18.4 and the page on the home screen.',
          'Without a connection the tiles stay as they were, and the screen says since when. It reconnects by itself.',
          h('taking-off', 'Taking the tablet off again'),
          `Take the tablet’s account off the list, and the shared tiles are gone from it at once. Then leave the wall mode and choose ${b(t('Sign out'))} in the account menu. If the tablet is lost, set a new password for its account to sign it out.`,
        ),
        see: ['sharing', 'account'],
      },
      account: {
        title: 'Your account',
        short: list(
          `The button with your initials opens the menu, with ${b(t('Settings'))} and ${b(t('Sign out'))}.`,
          by(
            f.mail,
            `${b(t('Forgot your password?'))} on the sign-in page sends you a code for a new one.`,
            `If your server sends e-mail, ${b(t('Forgot your password?'))} on the sign-in page sends you a code for a new one.`,
            `For a new password, ask the people who run ${app} for a link.`,
          ),
          (someChannel || f.devices !== false) && `${b(at('channels'))}: how your assistant can reach you besides the board.`,
          `${b(at('account'))}: change your name, download your tiles or delete your account.`,
        ),
        body: p(
          by(
            f.registration === null ? null : f.registration === 'open',
            `Anyone can open a board on ${app} with an e-mail address. ${b(t('Create a board'))} is on its first page.`,
            `If your server offers it, anyone can open a board with an e-mail address (${b(t('Create a board'))} on its first page). Otherwise you need an invitation.`,
            f.registration === 'closed'
              ? `No new boards are being made on ${app} right now. If you have one, you can sign in as before.`
              : `A board on ${app} starts with an invitation from the people who run it.`,
          ),
          // Where the terms of use are, and when the board asks for them.
          by(
            f.terms,
            `The terms of use of ${app} are under ${b(t('Terms of use'))} at the foot of every page. You accept them when you create your board. If they change, ${b(t('Notifications'))} tells you, and ${b(t('Read the terms'))} shows them with ${b(t('Accept'))}.`,
            `If your server has terms of use, they are under ${b(t('Terms of use'))} at the foot of every page. You accept them when you create your board.`,
            '',
          ),
          by(
            f.mail,
            'You sign in with your username or your confirmed e-mail address, and your password.',
            'You sign in with your username and your password. Where your server sends e-mail, your e-mail address works too.',
            'You sign in with your username and your password.',
          ),
          h('settings', 'The menu and the settings'),
          `The button with your initials opens the account menu. ${b(t('Arrange'))}, ${b(t('See it as others do'))}, ${b(t('First steps'))}, ${b(t('Settings'))} and ${b(t('Sign out'))} are there.`,
          `${b(t('Settings'))} has the groups ${b(t('Board'))}, ${b(t('AI'))}, ${b(t('Data'))}, ${b(t('Sharing'))} and ${b(t('Account'))}. Admins also see ${b(t('Admin'))}. Type in the search field to find a setting, such as ${b(t('Language'))}. ${b(t('Your lists'))} opens a page of its own.`,
          `Your full address is under your name in the account menu, such as anna@example.org.` +
            by(f.otherServers, ' People on other Tilee servers can offer you a tile with it.', ' If your server offers it, people on other Tilee servers can offer you a tile with it.', ' It only names you: nothing can be sent to it.'),
          h('signing-in', 'A new password, and other ways to sign in'),
          by(
            f.mail,
            `${b(t('Forgot your password?'))} on the sign-in page sends a code to your e-mail address. If your account has no address, the person who runs ${app} can give you a link.`,
            `If your server sends e-mail, ${b(t('Forgot your password?'))} on the sign-in page sends a code to your address. Otherwise the person who runs ${app} can give you a link.`,
            `To set a new password, ask the person who runs ${app} for a link.`,
          ),
          `While you are signed in, you can change your password in ${b(at('password'))}. Both sign you out on your other devices. Setting a forgotten password also removes ${f.passkeys === false ? '' : 'your passkeys and '}sign-ins through other services.`,
          by(
            f.passkeys,
            `With a passkey you sign in without your password. Open ${b(at('passkeys'))} and press ${b(t('Add a passkey'))}. ${b(t('Sign in with a passkey'))} is then on the sign-in page.`,
            `If your server offers passkeys, you can sign in without your password. Open ${b(at('passkeys'))} and press ${b(t('Add a passkey'))}.`,
            '',
          ),
          `Some servers also let you sign in with an account at another service. ${b(at('sign-ins'))} adds it. That service learns when you sign in here. This server only keeps its name and your id there.`,
          by(
            f.mail,
            `${b(at('address'))} adds or changes your e-mail address. A code is sent to it first. Other people on ${app} never see the address.`,
            `If your server sends e-mail, ${b(at('address'))} adds or changes your address. A code is sent to it first. Other people never see it.`,
            '',
          ),
          h('reaching-you', 'Where your assistant can reach you'),
          `You set this in ${b(at('channels'))}.`,
          f.telegram !== false &&
            `${f.telegram === null ? 'If your server offers Telegram, press' : 'Press'} ${b(t('Connect Telegram'))} and send the code to the server’s bot. You can then write to your assistant in Telegram, and it answers there. If the bot has topics, each tile chat can have its own. You can also choose what else is sent there, such as results of routines or lines from ${b(t('Today'))}. ${b(t('Disconnect'))} ends it.`,
          f.mail !== false &&
            `${f.mail === null ? 'If your server sends e-mail, you' : 'You'} can also get messages by mail once your address is confirmed. You can’t reply to them.`,
          f.devices !== false &&
            `${b(t('Notifications on this device'))}${f.devices === null ? ', if your server offers them' : ''}: press ${b(t('Turn on'))} on the phone or computer where you want them, and allow them in the browser. On an iPhone or iPad, first add the board to your home screen and open it there. A notification shows the tile’s name and the first line. ${b(t('Remove'))} ends it for a device.`,
          (f.telegram !== false || f.devices !== false) &&
            `${b(t('Questions from people I share tiles with'))} sends you those too.${f.devices === false ? '' : ` ${b(t('When I need to answer something'))} tells your devices when something has waited for your answer for two minutes.`}`,
          f.telegram === false && f.mail === false && f.devices === false && 'This server has no way to reach you outside the board.',
          h('apps', 'An AI app of your own'),
          // Apps with access (MCP): an AI app of the person's own on the board, where the server lets them in.
          by(
            f.apps,
            apps(app),
            `If your server offers it, you can let an AI app of your own, such as Claude or ChatGPT, use your board. ${b(at('apps'))} then shows the address to add in the app. ${b(t('Remove access'))} ends an app’s access.`,
            `On ${app}, no AI app of your own can use your board. The people who run it haven’t switched that on.`,
          ),
          h('page-accounts', 'Time zone and page accounts'),
          `${b(at('timezone'))} sets the time your routines run in. ${b(at('page-accounts'))} creates an account that you look after with others, such as a club’s, and switches to it. Only its owner can remove other managers or delete it. The owner is whoever has managed it longest.`,
          h('leaving', 'Taking your tiles along, and deleting your account'),
          // Downloading before deleting: first what a person takes along, then leaving.
          `${b(t('Download my tiles'))} in ${b(at('account'))} gives you a zip file with your tiles, their data and scripts, and your board’s layout and look. A short text in it says how to use them on another board. It has no keys, no sign-ins, no history and nothing that others share with you. While your AI is offline, scripts may be missing.`,
          `${b(t('Delete account'))} in ${b(at('account'))} asks for your password and your username. It can’t be undone. This is deleted:`,
          list(
            'your board with its tiles and their data, your chats, routines, shares and lists',
            `your page and sites${f.mail === false ? '' : ', your e-mail address'}${f.passkeys === false ? '' : ', your passkeys'}, and everything your AI made on the server`,
            'page accounts that only you manage',
          ),
          `Copies that others took stay with them.${f.ownComputer === false ? '' : ' Your own computer is disconnected, and its files stay there.'} Nobody can take your username for 12 months.${by(f.mail, ' If your e-mail address is confirmed, you get one last mail.', ' Where your server sends e-mail, you get one last mail.', '')}`,
          `You can also delete a page account alone in ${b(at('page-accounts'))}. An admin’s account can only be deleted by the person who runs the server.`,
          h('administrators', 'For admins'),
          `Admins have the group ${b(t('Admin'))} at the end of the settings:`,
          list(
            `${b(at('accounts'))} lists every account${f.mail === false ? '' : ' with its e-mail address'}. ${b(t('Delete'))} deletes an account after you type your password and its username. The switch ${b(t('Builder'))} turns the builder off for a person, and their tiles stay. ${b(t('Try again'))} appears when a place for someone’s AI couldn’t be made. Workspaces of deleted accounts that you have to remove by hand are below the list.${by(f.terms, ' You also see who hasn’t accepted the terms of use.', ' Where the server has terms of use, you also see who hasn’t accepted them.', '')}`,
            `${b(at('new-accounts'))} says who can register and how many places are left. You create invitation links there. ${b(t('New accounts get the builder'))} applies to everyone who joins from then on.`,
            `${b(at('server-ai'))} has the models for the people on this server. ${b(t('Add a model'))} connects a computer with a good graphics card, or adds a paid model with your key from OpenRouter. For each model you say who may use it. You pay for paid models, so each person has a monthly limit in dollars.`,
          ),
        ),
        see: ['who-reads-what', 'more-help'],
      },
      'own-computer': {
        title: 'Your AI on your own computer',
        short: list(
          ...by(
            f.ownComputer,
            [
              'Your AI can run on your own computer instead of this server.',
              `${b(at('workspace'))} has the three steps. The computer needs Docker.`,
              'Without an AI your board works with ready-made tiles, but has no chat and no routines.',
            ],
            [
              'Whether your AI can run on your own computer depends on your server.',
              `If it can, the settings have ${b(at('workspace'))}.`,
            ],
            [`On ${app}, your AI runs on the server. You don’t have to set anything up.`],
          ),
          `${b(at('connectors'))} lets a tile reach a device in your home, such as a smart plug.`,
        ),
        body: by(
          f.ownComputer,
          ownComputer(f, `On ${app}, it can run on your own computer.`),
          ownComputer(f, `Whether it can run on your own computer depends on your server. If it can, the settings have ${b(at('workspace'))}.`),
          `On ${app}, every AI runs on the server. You don’t have to set anything up, and running it on your own computer isn’t offered here.`,
        ) + '\n\n' + connector(),
        see: ['agent'],
      },
      keyboard: {
        title: 'The keyboard',
        short: list(
          'Tab moves on, Enter presses, Escape closes.',
          'While you arrange, the arrow keys move a tile, and with Shift they change its size.',
          'On a Mac or an iPad, Command and K open and close the chat.',
        ),
        body: list(
          'Tab moves to the next button, link or field. Shift and Tab move back. Enter or Space presses a button. Escape closes the chat, a menu or a window.',
          'In menus and lists, the up and down arrow keys move from entry to entry.',
          `On the board, the first press of Tab shows ${b(t('Skip to the tiles'))}. Enter goes straight to your first tile.`,
          `On the board, \`/\` opens ${b(t('All tiles'))}. In the settings, it goes to the search field. Enter there opens the first result.`,
          'While you arrange, Tab moves from tile to tile. The arrow keys move a tile, and with Shift they change its size. Ctrl and Z take back the last change, on a Mac Command and Z. Escape ends arranging.',
          'In the chat, Enter sends. Shift and Enter start a new line. After /, Tab completes a command. On a Mac or an iPad, Command and K open and close the chat.',
          `On a tile someone shares with you, press Enter on ${b(t('Press to use'))}, then Tab. If a tile takes the keyboard by itself, the board stops it. ${b(t('Show it again'))} brings it back.`,
          `In this help, Enter on ${b(t('Read more'))} opens a topic, and ${b(t('Help'))} at the top leads back. In ${b(t('Search the help'))}, Enter opens the first result.`,
        ),
      },
      'who-reads-what': {
        title: 'Who can read what',
        short: list(
          `The people who run ${app} can read your board, your tiles’ data and your chats, but never your password.`,
          'The people you share with see only the tiles and notes you share with them, and your name.',
          `What your AI reads for its work goes to its vendor.${f.serverAi ? ` With ${b('Server AI')}, the page says who can read along.` : ''}`,
        ),
        body: p(
          h('server', 'The people who run the server'),
          `The people who run ${app} can read what the server keeps:`,
          list(
            `your board, your tiles and their data, and your chats${f.mail === false ? '' : ', and your e-mail address'}`,
            'the notes you show to others',
            'your AI’s files, its database, your keys and its sign-in, if your AI runs on the server',
          ),
          f.mail !== false && 'The server’s admins see every account with its e-mail address.',
          f.voice !== false &&
            `What you say into the microphone of a chat${f.voice ? '' : ', where your server offers one,'} goes to the server, which turns it into words. It keeps no recording and sends none to anyone else.`,
          f.ownComputer !== false &&
            `When your AI runs on your own computer${f.ownComputer === null ? ', where your server offers that' : ''}, its sign-ins and your tiles’ scripts are only there. Your board, its data and your chats are still on this server. The person who runs that computer also sees your chats, the files you attach and the codes of your sign-ins.`,
          'Nobody can read your password. Keys that you give for a tile are encrypted on the way to your AI, and the server can’t read them in passing.',
          f.events !== false && h('monitoring', 'A program that watches over the server'),
          f.events !== false &&
            `${f.events ? `The people who run ${app} have a program watch over it, to notice faults and misuse.` : 'If your server has such a program, it helps the people who run it notice faults and misuse.'} It learns that something happened, such as a sign-in, a wrong password, a shared tile or an answer that ended${f.otherServers === false ? '' : ', and with which other server a tile was shared'}. It never learns what is in a tile, a message or a note. Accounts have made-up names there.`,
          h('people', 'The people you share with'),
          `They see only the tiles and notes you share with them, and your name. Only you see who is on your lists${f.mail === false ? '' : `, and nobody else on ${app} sees your e-mail address`}. Anyone can see a public link${f.pages === false ? '' : ', and your page once you switch it on'}. Everyone on ${app} can see and copy what you offer in the gallery.`,
          f.otherServers !== false &&
            `When you share a tile with somebody on another server${f.otherServers ? '' : ', where your server offers it'}, the person who runs that server can read it too. They also learn your name and your full address, even if the tile isn’t taken.`,
          h('vendor', 'The vendor of your AI'),
          'What your AI reads for its work goes to its vendor, under your account there. That is your messages, the files you attach, and what it looks at on your board. Your terms with the vendor say what they may do with it.',
          f.serverAi !== false &&
            `${f.serverAi ? '' : 'Where your server has one, '}${b('Server AI')} isn’t under an account of yours. What an open model reads goes only to a computer of the people who run the server, and they can read it. What a paid model reads goes to OpenRouter and to the company that makes the model. The page says for each model which it is. The same is true for ${b(t('Plain chat'))}.`,
          `When ${f.serverAi === false ? '' : `${b('Server AI')} or `}${b('OpenCode')} searches the web, the search words go to Exa, a search service.`,
          (f.telegram !== false || f.mail !== false || f.devices !== false) && h('messages', 'Messages and notifications'),
          someChannel &&
            list(
              f.telegram !== false && `Messages through Telegram pass through Telegram’s servers${f.telegram === null ? ', where your server offers it' : ''}.`,
              f.mail !== false && `What the board sends you by mail passes through your mail provider${f.mail === null ? ', where your server sends e-mail' : ''}.`,
            ),
          f.devices !== false &&
            `Notifications on your devices${f.devices === null ? ', where your server offers them,' : ''} are encrypted and pass through Apple, Google, Mozilla or Microsoft. They learn when something is sent and how much, but not what. The text shows on your lock screen unless you hide previews in your phone’s settings.`,
        ),
        see: ['sharing', 'more-help'],
      },
      'more-help': {
        title: 'Where this help ends',
        short: list(
          `Something doesn’t work as this help says? Ask the people who run ${app}.`,
          by(f.imprint, 'Their imprint says who they are.', '', ''),
        ),
        body: p(
          `Only the people who run ${app} can:`,
          list(
            f.registration !== 'open' && f.registration !== 'closed' && 'invite someone new',
            by(
              f.mail,
              'give you a link for a new password, if your account has no e-mail address',
              'give you a link for a new password, where e-mail can’t',
              'give you a link for a new password',
            ),
            f.mail !== false && 'remove the e-mail address from your account',
            'find out why something doesn’t work as this help says',
          ),
          // The way to the operator is their imprint, where there is one.
          by(f.imprint, 'Who they are is in their imprint, linked below.', '', ''),
          by(f.privacy, f.imprint ? 'Their privacy notice is linked below too.' : 'Their privacy notice is linked below.', '', ''),
          h('own-server', 'A server of your own'),
          `You can run a server like this one yourself, for example on a computer at home for your family. With a good graphics card it can also run an open model as the AI for all of you. The address of this server with ${b('/selfhost')} at the end leads to the program that sets it up.`,
        ),
      },
    },
  };
};

/** Apps with access: letting an AI app in, what it may do, where its reading goes, and ending it. */
function apps(app: string): string {
  return p(
    `On ${app} you can let an AI app of your own, such as Claude or ChatGPT, use your board. ${b(at('apps'))} shows ${b(t('Your board’s address for apps'))}. Add it in the app as a remote MCP server. A page of this board then opens. Sign in, and choose ${b(t('What it may do'))}: read, change your tiles’ data and ${b(t('Today'))}, or write to your assistant. ${b(t('Allow'))} asks for your password. Only go on if you started this yourself.`,
    `An app can’t do more than your assistant. It can’t share a tile, allow a routine, see a key or change how a tile works. Its messages to your assistant show in the chat with the app’s name. What it reads goes to the company behind it, including tiles that others share with you. ${b(t('Remove access'))} in ${b(at('apps'))} ends its access at once.`,
  );
}

/** A connector at home: what it is, where it is made, and the yes before anything of a tile runs there. */
function connector(): string {
  return `${h('at-home', 'A device in your home')}\n\nSome devices, such as a smart plug, can only be reached from your home network. A connector is a program on a computer in your home that runs a tile’s script there. ${b(at('connectors'))} creates one and shows its key once, with the command that starts it. The computer needs Docker. Before a tile runs there, you see its files and the addresses it wants to reach, and allow it. The tile’s keys go encrypted to the connector and nowhere else.`;
}

/** The part about one's AI on one's own computer, where the server offers it (or may). */
function ownComputer(f: HelpFacts, whether: string): string {
  return p(
    `Your AI and your tiles’ scripts run on this server or on your own computer. ${whether}`,
    h('without', 'Without an AI'),
    'Without an AI you can still add tiles that need no script, arrange and share them, and change the look. There is no builder, no assistant and no routine.',
    f.serverAi && `${b(t('Plain chat'))} still works if your account may use ${b('Server AI')} (see “Your AI”).`,
    by(
      f.managedOnRequest,
      `The simplest way is ${b(t('Run it on this server'))} in ${b(at('workspace'))}, as long as the server has places left. It takes about a minute. ${b(t('First steps'))} does it too when you connect your AI there.`,
      `Where your server offers it, ${b(t('Run it on this server'))} in ${b(at('workspace'))} lets your AI run on the server. ${b(t('First steps'))} on your board shows the way to an AI too.`,
      `${b(t('First steps'))} on your board shows the way to one. If you hid it, ${b(t('First steps'))} in the account menu brings it back.`,
    ),
    h('connecting', 'Connecting your own'),
    `Open ${b(at('workspace'))}. Under ${b(t('On your own computer'))}, press ${b(t('Run it on your own computer'))} and type your password. From then on nothing on your board can change until your computer has connected, so have Docker ready first. There are three steps:`,
    list(
      `${b(t('Get the files'))}: download them, unpack them and open their folder in a terminal. Docker must be running.`,
      `${b(t('Save the key'))}: the page shows the key only once, with a command that puts it into a file only you can read.`,
      `${b(t('Start it'))}: run one more command. The first start takes several minutes.`,
    ),
    `Your computer then takes your board over, and you can connect your AI. If you lost the key, ${b(t('Replace key'))} makes a new one.`,
    'Keep the key like a password. The person who runs that computer sees your chats, the files you attach and the codes of your sign-ins. They can also change your board and what others see of it. Changing your password ends the key.',
    h('disconnecting', 'Back to the server'),
    `${b(t('Disconnect your computer'))} ends the key at any time. ${b(t('Keep my board here'))} in ${b(t('First steps'))} leads there. Your board is then on the server again, as your computer last saved it. To go on with your AI, connect a computer again or let it run on the server.`,
  );
}
