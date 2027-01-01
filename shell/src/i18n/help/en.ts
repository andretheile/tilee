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

/** "Telegram", "mail", "Telegram or mail": the ways a server may reach a person, by what is known of them. */
/** Two ways or one, joined by `word`. */
const list2 = (a: string | false, c: string | false, word: string) => [a, c].filter(Boolean).join(` ${word} `);

/** When a tile's lines reach the phone: once Telegram is paired or a device allowed, as far as the page knows the server. */
function phoneWhen(f: HelpFacts): string {
  const ways = list2(
    f.telegram !== false && (f.telegram === null ? 'your server offers Telegram and you paired it' : 'you paired Telegram'),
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
    lead: `Your board${f.app ? ` on ${app}` : ''} in short. Each topic has a page of its own with everything about it.`,
    groups: { board: 'Your board', day: 'Your day and your assistant', others: 'With others', account: 'Account and server' },
    parts: {
      tiles: {
        title: 'Tiles',
        short: list(
          'A tile is an app on your board, such as a list, a calendar or the weather.',
          `${b('+')} at the top of the board adds one.`,
          `Its title opens it. ${b(t('More'))} (…) changes it, shares it or takes it off the board.`,
          `${b(t('Undo'))} and ${b(t('History'))} bring back what was there before.`,
        ),
        body: p(
          'Your board is made of tiles. A tile is an app of its own on the board: a list, a calendar, the weather, or a large one with a menu and pages. It keeps its data on the server, so it is there on every device you sign in on.',
          h('adding', 'Adding a tile'),
          `${b('+')} at the top of your board, beside the bell, adds a tile. It has every way to one:`,
          list(
            `${b(t('Ready-made'))} opens the gallery, where you take one;`,
            `${b(t('Describe it'))} opens the ${b(t('Chat'))} at the builder, which makes the tile you ask for;`,
            `${b(t('Shared with me'))} shows the tiles that others share with you;`,
            `${b(t('Taken off the board'))} lists your own tiles that aren’t on the board now, each with a button that puts it back.`,
          ),
          'The board then scrolls to the new tile, which has a frame around it for some seconds.',
          h('finding', 'Finding a tile'),
          `The name of your board, at its top, opens ${b(t('All tiles'))}: every tile by its name, those in folders too, with a search. A press on one opens it. On a computer the key \`/\` does the same.`,
          h('buttons', 'The buttons of a tile'),
          `A tile’s buttons are at the right of its title bar: the corners icon, the arrow and ${b(t('More'))} (…). They show while the pointer is over the tile or the keyboard is in it; on a phone the arrow and ${b(t('More'))} (…) are always there. ${b(t('More'))} (…) says how current the tile is and who sees it, as its title’s tooltip does, and holds ${b(t('Share'))}, which shares it, and its ${b(t('History'))}, at whose end is its ${b(t('Push address'))}, through which another program can send it data. In a long menu, what you seldom need is behind ${b(t('More…'))} at its end.`,
          `${b(t('Change this tile…'))} there begins a message to the builder about this tile, and you write what should be different. ${b(t('Take off the board'))} takes the tile off and deletes nothing: ${b(t('Undo'))}, for some seconds at the foot of the screen, puts it back where it was, and after that ${b(t('Taken off the board'))} under ${b('+')} brings it back to a free place. To remove a tile for good, ask the builder. On a board without an AI of its own, ${b(t('Remove'))} in that list does it: its data is kept for 7 days, and ${b(t('History'))} can bring it back (${b(t('Bring back'))}).`,
          h('cover', 'The cover and the opened tile'),
          'At rest a tile is its cover: what matters most, such as a figure or the first three items of a list, and at most one thing to do there, such as ticking an item off. Its title opens the tile over the board with all it has: the whole list, the fields to add something, its settings. Escape, the close button or the browser’s Back closes it again; on a phone the opened tile fills the screen, and its back arrow closes it.',
          `On a phone held upright, where the tiles stand in one column, a tile at rest is as high as what it shows, up to its height on a wide screen; one whose content goes on below fades out at its foot and shows ${b(t('More'))}, which opens it.`,
          `On a larger screen, ${b(t('Full screen'))} in an opened tile’s head makes it as large as the window, and the same button or Escape gives it its normal size again; the corners icon in a tile’s bar opens it so straight away.`,
          h('collapsing', 'Collapsing a tile'),
          `The arrow at the end of a tile’s bar, after ${b(t('More'))} (…), collapses the tile to its title bar, and opens it again. A tile with nothing to show, such as an empty list, is collapsed by itself until it has something, unless it says something under its title, such as a failed refresh; its bar then says ${b(t('Nothing yet'))} after its title, which a tile you collapsed doesn’t. What you choose stays: collapsed also when it has something, or open also while it is empty, on every device you sign in on; when your choice is what the tile would be by itself, it follows its content again. On a wide screen what stands below a collapsed tile moves up meanwhile, and goes back when you open it; its place on the board stays. A press on a collapsed tile’s title opens it as usual, and an empty tile opened says so near the top of its sheet. While you arrange on a wide screen, every tile shows its full size (on a phone, every tile is its bar), and while your AI is offline the arrow can’t change it.`,
          h('offline', 'While the network is away'),
          'What you change in a tile while the network is away, such as ticking items off in a shop, stays: a line under the tile’s title says that it is waiting, and it is saved as soon as the network is back, together with what others changed meanwhile. Keep the page open until the line is gone.',
          h('history', 'History and undo'),
          `${b(t('History'))} has two parts. ${b(t('Contents'))} says what was in the tile before its last changes, when they were made and by whom, and ${b(t('Put this back'))} puts it back, also while your AI is offline; only you see this. It is kept for 30 days, at most 20 changes of a tile; ${b(t('Delete earlier contents'))} deletes it sooner. ${b(t('How it is built'))} lists every saved version of the tile: ${b(t('Restore'))} brings an earlier one back as a new version; the tile’s data stays as it is.`,
          `When the assistant, a routine or the builder changed what is in a tile, its answer in the chat says what, and ${b(t('Undo'))} under it puts back what was there, as long as nothing else changed the tile since. You can also just tell the assistant to undo it, on your phone for instance.`,
          h('files', 'Files'),
          `${b(t('Add from a file…'))} in a tile’s ${b(t('More'))} menu, or a file dropped on the tile, opens its chat with the file attached; you send it. A tile that knows the kind of file, such as a duty roster that comes every month, reads it by itself, without the assistant. What was read in a file, a picture or a web page isn’t in the tile until you say so: a card says what would change, and first of all what wasn’t known. ${b(t('Look#at'))} shows the tile with the change, ${b(t('Take it over'))} puts it in, and ${b(t('Undo'))} takes it out again. It waits for 14 days.`,
          h('set-up', 'Fresh data and set-up'),
          'Some tiles fetch fresh data by themselves, with a small program of their own, and say when they were last updated.',
          `A tile that needs something from you first, such as a sign-in to a service or a first import, shows its ${b(t('Set-up'))} in its place: its steps in order, what is done, and a button for the next one. Nothing starts until you press it. When every step is done, the tile shows itself; ${b(t('Show the tile'))} shows it earlier, and ${b(t('Set-up'))} in its ${b(t('More'))} menu brings the steps back.`,
          h('services', 'Buttons that do something elsewhere'),
          `Some tiles have buttons that do something outside of ${theApp}, such as turning down the music in the kitchen. They do nothing until you allow it, once for each tile: ${b(t('Look and allow'))} under the tile’s title shows what its buttons may do, which addresses they reach and which of your keys go along, and ${b(t('Allow'))} is your yes. You are asked again when an action, an address or a key is added. Only you can press them: whoever you share the tile with sees neither the buttons nor what they answer. ${b(t('What its buttons may do…'))} in its ${b(t('More'))} menu shows all of it again, and ${b(t('Switch the buttons off'))} there stops them.`,
          h('shared', 'Tiles that others share with you'),
          `A tile that someone else shares with you shows their name in its title bar. Press it once before you use it (${b(t('Press to use'))}).`,
        ),
        clips: {
          files: {
            name: 'file',
            about:
              'A clip without sound: a spreadsheet with next month’s duties is dropped on the tile “Duty roster”. A window shows what would change, and once that is taken over, the month is in the tile.',
          },
        },
        see: ['chats', 'gallery', 'sharing', 'arranging'],
      },
      gallery: {
        title: 'The gallery',
        short: list(
          `${b('+')}, then ${b(t('Ready-made'))}, shows tiles to take, live with made-up data.`,
          `${b(t('Try it'))} lets you use one first, and ${b(t('Add to my board'))} gives you a copy of your own.`,
          `Something missing? ${b('+')}, then ${b(t('Describe it'))}, has the builder make it.`,
        ),
        body: p(
          `The gallery holds tiles and looks to take, and ideas to ask the builder for. Open it with ${b(t('Ready-made'))} under ${b('+')} at the top of your board. Every tile there shows itself, live, with made-up example data, never anybody’s own. Under ${b(t('Show'))} you choose what you see:`,
          list(
            `${b(t('Starters'))} come with ${theApp} and work without an account or a key.`,
            `${b(t('From people here'))}: tiles that people on ${app} offered to each other.`,
            `${b(t('From galleries'))}: tiles that people gave to everyone. Someone outside this server wrote them; each one says which gallery it comes from.`,
            `${b(t('Looks'))}: colours, corners and a font for your whole board, from people here and from galleries.`,
            `${b(t('Ideas'))}: things the builder can make for you. ${b(t('Ask for this'))} puts the idea into the builder’s chat, and nothing is sent until you send it.`,
          ),
          h('start', 'Where to start'),
          `Not sure where to start? ${b(t('First steps'))} on your board begins with two sentences that you complete: who your board is for, and what it should help with. Below them stand the starters that fit, with made-up data. Press one to leave it out. One press on the button keeps the others on your board, each empty and ready for your own entries. They need no AI. While the server still sets up your board, you can choose already, and your tiles come by themselves when it is ready. What you chose stays on your page and isn’t kept. ${b(t('Skip'))} hides that step in this browser; on an empty board ${b(t('Suggest tiles'))} brings it back, and so does the line at the top of the gallery.`,
          h('script', 'A script of your own'),
          `Without an AI you can put your own script on the board: ${b(t('Write a script'))} on the card ${b(t('A script of your own'))} asks for a title, a few lines in Python, JavaScript or for the shell, and how often they run. The tile shows the end of what the last run printed, or why it failed. ${b(t('Change the script…'))} in its ${b(t('More'))} menu opens it again, and only you see it. Its card is there once your board has an AI of its own.`,
          h('taking', 'Taking a tile'),
          `${b(t('Try it'))} opens a tile in the gallery so that you can use it before you take it; nothing you do there is kept. ${b(t('Add to my board'))} puts a copy on your board. ${b(t('Start from this'))} does the same and opens the builder’s chat with a request to change your copy, for you to finish and send. Your copy is yours: it doesn’t change by itself when its maker changes theirs.`,
          'Before you take a tile that someone else made, the page says who wrote it and that a tile’s page can pass on what you put into it. If it brings a script, a small program, the page shows the script in full and what it contacts: read it before you take it. A tile with a script can’t be taken onto a board without an AI of its own.',
          `On a board without an AI of its own, the card of a tile with a script or a project says ${b(t('Needs your AI'))}, and in place of ${b(t('Add to my board'))} it has ${b(t('Connect your AI first'))}, which leads to the way to one.`,
          'A tile that runs a project of packages, from this server or from a gallery, shows it before you take it: the packages from PyPI that will be installed, the hosts its code may reach, and what its maker or the gallery says it is for. When you agree to exactly that, the project is set up for you first, and the tile follows; if either fails, nothing of it stays. A project from a gallery comes from that gallery, as its maintainers took it, never from the tile.',
          `A tile from the gallery shared with everyone can bring instructions for your assistant, reviewed there. Before you take it, the page shows their whole text and what they reach; your assistant follows them only if you tick ${b(t('Let my assistant follow these instructions.'))}, and without the tick the tile comes with them switched off. An update that changes them shows what changes and asks again. If the builder changes them, they are your own from then on. When the gallery takes the tile away, or an administrator of this server hides it, they are switched off by themselves. Tiles from this server’s gallery or from other galleries come without such instructions.`,
          h('updates', 'A newer version'),
          `When what you took has a newer version, its card in the gallery says so beside “On your board”, and the tile’s ${b(t('More'))} menu offers the update; your board itself doesn’t show it. Before you say yes, the page says what changes: the page of the tile, each script that comes, changes or goes (another person’s script shown in full, as at a take), keys it newly asks for, the sites its scripts newly contact, a project it sets up or changes, and a newer form of its data. The update keeps the tile’s name, its place, its data, its keys and who it is shared with. If you or the builder changed the tile since you took it, the page says so: the update replaces those changes, and the tile’s ${b(t('History'))} keeps them. A tile whose record of where it came from was removed can’t be updated.`,
          h('looks', 'Looks'),
          `${b(t('Try it'))} on a look shows it on your own board, and nothing is kept until you press ${b(t('Use this look#own'))}. Then it is one of ${b(t('Your looks'))} in ${b(at('look'))}, and yours: it doesn’t change by itself. When it has a newer version, its card offers it with ${b(t('Take version {version}', { version: 2 }))}, and asks first if you changed yours.`,
          `To share a look of your own, open ${b(at('look'))} and press ${b(t('Share…'))} under it. You write its title and a sentence about it, say yes, and ${b(t('Share it here'))} lets everyone with an account on ${app} take a copy. It holds only the look: nothing of your board, your tiles or your picture. ${b(t('Withdraw it'))} takes it back; whoever took it keeps theirs. A look that you took can be shared once you changed it, and then says which one it was made of.${f.galleryProposals === true ? ` ${b(t('Propose it for everyone'))} suggests it to the gallery for everyone, as with a tile: an administrator looks at it first.` : ''}`,
          h('visitors', 'Without an account'),
          `On a server where anyone can sign up, someone without an account can look through its gallery too, from ${b(t('Try the tiles'))} on the first page they see: the starters and the tiles of the galleries it follows, each live with made-up data. ${b(t('Sign up to use it'))} leads to the sign-up, and afterwards your gallery shows the tile you chose; you add it to your board yourself. Three starters to try stand on that first page too.`,
          h('offering', 'Letting others take a copy of yours'),
          `To let others take a copy of a tile of yours, ask the builder for it in its chat, in your own words, such as “put my weather tile into the gallery”. It makes a copy with made-up example data in place of yours and nothing personal, and the next step stands under its answer: the copy, live and file by file, your consent with its full text, and ${b(t('Offer it here'))}, which puts it into this server’s gallery: everyone with an account on ${app} can see it and take a copy. Nothing is offered without that press of yours; the builder can’t do it. The tile’s ${b(t('Share'))} dialog shows the same steps under ${b(t('Copies for others'))}: there ${b(t('Ask the builder to make it'))} sends the builder that request for you, and ${b(t('Withdraw'))} takes the tile out of the gallery again; copies others took stay with them. Your own card in the gallery has ${b(t('Copies for others'))} too, which opens the same place. When the builder changes a tile of yours that is in the gallery, a line under its answer says so, and ${b(t('Make a new copy'))} asks it for one (the dialog says the same). The new version is then one step, under the builder’s answer and in the dialog alike: what changed since the version you offered, in words, your consent again, and one button that offers it here and, if your last version went to the gallery for everyone, proposes it there too with last time’s card. The gallery for everyone counts its versions by itself. Copies others took keep their version until they say yes to the new one.`,
          f.galleryProposals === true
            ? `The third step, ${b(t('In the gallery for everyone'))}, proposes it to the gallery that every server of this product can follow. Its card is filled in from your tile and your name; ${b(t('Propose it for everyone'))}, after a consent of its own, proposes exactly the copy in this server’s gallery. Nothing leaves this server until its administrator has looked at it and sent it; the proposal then names you by your handle on this server, publicly. The step says where it stands: waiting, proposed at the gallery with a link, in the gallery, or not taken. While it waits, ${b(t('Take it back'))} takes it back, also on your card in the gallery; once that gallery has taken it, it can’t be taken back. A new version proposed while the last proposal hasn’t ended takes its place; your notifications say how a proposal ended, and when one couldn’t be sent because that gallery has the version already.`
            : f.galleryProposals === false
              ? 'This server has no account at the gallery for everyone, so a copy goes no further than this server’s gallery.'
              : 'On a server with an account at the gallery for everyone, which every server of this product can follow, a third step proposes the copy there once the administrator has looked at it, naming you by your handle on the server. Once that gallery has taken it, it can’t be taken back.',
          f.galleryProposals !== false &&
            'A tile that runs one of your projects of packages takes the project along when the gallery for everyone doesn’t have it with the same packages and hosts: when you agree, its packages, its hosts and what you say it is for go to everyone too. When that gallery has it already, only the tile goes.',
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
          `${b(t('Arrange'))}, in the account menu at the top of your board, lets you move tiles and change their size; it is in a tile’s and a folder’s ${b(t('More'))} (…) too. Drag a tile to move it, and its corner to change its size; on a touch screen, hold a tile a moment, then drag it. Two tiles of the same size change places. Otherwise the others make room and close up again by themselves, so the board never has a gap, also after you took a tile off. Everything is saved as you go: ${b(t('Undo'))} takes back one change after the other, and ${b(t('Done'))} ends arranging.`,
          h('phone', 'On a phone'),
          `On a narrow screen, such as a phone held upright, the tiles stand in one column. There ${b(t('Arrange'))} shows every tile and folder as its bar, so that the whole order fits on a screen or two. Hold one a moment and drag it, or drag it by the points at its start; its two arrows move it one place up or down. This order is only for narrow screens: the board on a wide screen keeps its own. In an open folder, ${b(t('Arrange'))} does the same with its tiles. After ${b(t('Done'))} every tile is as it was: a collapsed one stays as high as its title bar in the column, and the tiles below it move up. While your AI is offline, the board can’t be rearranged.`,
          h('mornings', 'Each morning by itself'),
          `Your board can also arrange itself each morning: ${b(at('arrange'))} makes a routine ${b(t('Morning#routine'))} at the time you choose, or lets one of your routines arrange too. Its run sends you a short message about the day and puts your tiles in the order of what matters today. Your board then stands in that order from the top left, each tile at its own size, a collapsed one as its bar, and a folder as one entry, and a line above the tiles says which routine arranged it; ${b(t('Use my own order'))} there brings back your own order for the rest of the day. Arranging by hand does too: ${b(t('Arrange'))} always shows your own order, and on a phone its note says that today’s order ends. The next morning the routine arranges again.`,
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
          'Tiles that belong together can be in a folder, such as the shopping list, the chores and the birthdays of a family. On the board a folder is one cover; its title opens the folder as a page of its own, where each of its tiles shows its cover again and opens over the folder. A folder holds tiles, never another folder, and a tile is in one folder at most.',
          h('moving', 'Putting tiles in and taking them out'),
          `To put a tile into a folder, open its ${b(t('More'))} (…) and choose ${b(t('Put into folder…'))}, then a folder, or ${b(t('New folder…'))} with a name: the new folder stands where the tile stood. While you arrange, you can also drag a tile onto a folder’s cover; the tile then says into which folder it goes before you let go. In a folder, a tile’s ${b(t('More'))} (…) takes it out again, back to a free spot on the board; when the last tile goes, the folder goes with it.`,
          h('menu', 'The cover and the menu of a folder'),
          `A folder’s cover is one of its tiles, chosen with ${b(t('Show on the cover'))} in that tile’s ${b(t('More'))} (…), or the page makes it from a line of each tile. When a tile in the folder has a problem, its cover shows the mark too. A folder has a ${b(t('More'))} (…) of its own, on its cover and beside its name when it is open: ${b(t('Rename…'))} gives it another name, and ${b(t('Dissolve folder'))} puts its tiles back onto the board without removing any; in the open folder, ${b(t('Arrange'))} arranges its tiles. What there is to do with one of its tiles is in that tile’s menu, in the open folder.`,
          'Back at the top of the folder, Escape or the browser’s Back leads out of it: from an open tile to the folder, and from the folder to the board.',
          h('sharing', 'Sharing a folder’s tiles'),
          `${b(t('Share'))} in the folder’s ${b(t('More'))} (…) shares each of your own tiles in it with the people you choose, in one go, each as if you shared it on its own; the folder itself isn’t shared. It says first which tiles it shares and which not: a tile someone shares with you is theirs to share. When you later put a tile into a folder whose tiles are all shared alike, the page asks once whether to share it so too. To stop sharing a tile, use its own ${b(t('Share'))}. Someone who gets several tiles from you in one go has one notification, and its button puts them into a folder of their own, named after yours to start with.`,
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
          `${f.serverAi ? `${f.app ? app : 'Your board'} works with ${b('Server AI')}, the AI of this server, if your account may use it, or with your own AI` : `${f.app ? app : 'Your board'} has no AI of its own. It works with yours`}, such as Claude or ChatGPT, signed in with your own subscription or key. Your AI does what the builder and the assistant in the chat do. It has a place of its own on the server or on your computer, where your tiles’ scripts run too.`,
          `${f.serverAi ? 'Without either' : 'Until you connect one'}, your board has no builder, no assistant and no routines.`,
          h('connecting', 'Connecting your AI'),
          `The quickest way is ${b(t('First steps'))} on your board. Once it has asked about your first tiles and your look, you can pick the AI you already use under ${b(t('Connect your AI'))} and go on, for example with ${b(t('Connect {agent}', { agent: 'Claude' }))}. ${by(
            f.managedOnRequest,
            'The server then sets up a place for your AI, which takes about a minute. ',
            'If your AI has no place to run yet, it says first how your server offers one. ',
            f.ownComputer ? `On ${app}, your AI runs on your own computer, which you connect first, and ${b(t('Show me the steps'))} leads to it. ` : '',
          )}The sign-in opens by itself, and after it the builder’s chat, with examples to begin with.`,
          `Your board works without an AI too: ${b(t('Not now'))} puts the offer away, and ${b(t('First steps'))} in the account menu brings it back.`,
          `To connect an AI in the settings, open ${b(at('agents'))} and press ${b(t('Connect'))} beside it. You sign in on its vendor’s own site, in a new tab; this board never sees your password. ${b(t('Stay signed in'))} says for how long; from ${b(t('First steps'))}, that is until you sign out, unless you chose a time before. The sign-in is stored where your AI runs; the time limit removes it when the time is up. ${b('OpenCode')} takes a key instead, which you make at a provider such as OpenRouter: choose the provider and paste the key.`,
          `If more than one AI is signed in, ${b(t('Chat'))} in the same panel chooses the one that answers the chat. ${b(t('Pause'))} pauses an AI for a while: the chat and routines wait.`,
          f.serverAi !== false && h('server-ai', 'Server AI'),
          f.serverAi !== false &&
            `${f.serverAi ? 'This server also has an AI of its own' : 'Some servers also have an AI of their own'}, ${b('Server AI')}. It needs no subscription and no sign-in, and it is in ${b(at('agents'))} if whoever runs the server lets your account use it. Then it answers the chat by itself, until you connect an AI of your own. It has one model or several, and you see those that your account may use; with several, ${b(at('models'))} chooses one for each kind of work.`,
          f.serverAi !== false &&
            `Most of them are open models, each on a computer of whoever runs the server or at their home. That person could read what you write to them. Everyone who may use such a model shares it: when many ask at once, your answer waits for its turn. While its computer is switched off or asleep, the model is away too, and the chat says so. Others are paid: what you write to them goes through OpenRouter to the company that makes the model, and whoever runs the server pays. You have a limit for each of them; once it is used up, that model answers you again from the next month. The page says beside each model where it is.`,
          f.serverAi !== false &&
            `An open model mostly takes longer than other AIs, above all for making tiles in the ${b(t('Builder'))}, and a small one may fail at that. If you make many tiles, an AI of your own is worth connecting for that.`,
          f.serverAi !== false && h('plain-chat', t('Plain chat')),
          f.serverAi !== false &&
            `If your account may use ${b('Server AI')}, you also have a page that only talks with it, ${b(t('Plain chat'))} in the account menu, at the address of this server with ${b('/chat')} behind it. It has a list of conversations that only you open, keeps them until you delete them, and shows the same ones on each of your devices once you sign in. It is quick because it has nothing to do with your board: it sees none of your tiles and changes nothing, and it doesn’t look on the internet. On a phone you can put it on the home screen beside the board, as an app of its own. If your account may use several models, you choose one for each conversation, below the text field.`,
          f.serverAi !== false &&
            `Your board does know of it: ask the ${b(t('Assistant'))} what was said there, such as “What did the plain chat say about the paint?”, and it looks. It does that only when you ask. What it reads there goes to the vendor of the AI that answers on your board, like everything else that it reads.`,
          h('runs', 'When your AI works'),
          `Each time your AI works on something is a run. A run uses your own plan with its vendor, or your own key. A larger model and a higher thinking level use more of it; routines run often and by themselves, so they are the place to save. Whether your plan may be used this way is in your terms with the vendor, which are yours to check.`,
          'A run starts by itself only:',
          list(
            'for a routine, at its time, or when its tile asks for it and you allowed that;',
            f.telegram !== false && `for a message you write to your assistant on Telegram${f.telegram === null ? ', if your server offers it' : ''}.`,
          ),
          'Everything else starts when you send a message or press a button. A tile’s own program that fetches fresh data isn’t a run of your AI.',
          h('models', 'Model, thinking and internet'),
          `${b(t('Models'))} in the same place chooses the ${b(t('Model'))} and how hard it thinks (${b(t('Thinking'))}) for the builder, the assistant and routines, and how much of the ${b(t('Internet'))} the assistant and routines have; the builder always has it. In the chat, /model and /effort change them for one conversation.`,
          f.mailboxes !== false && h('mail', 'Your mail'),
          f.mailboxes === true
            ? `Your mail: where your AI's vendor brings your mail, that is the better way. Claude brings your mail and calendar from your Claude account: connect them at claude.ai, allow the tools that read, and leave sending and deleting on asking. For the others, ${b(at('mailbox'))} connects your mailbox here: your provider's server, your user name and an app password. Your assistant and its routines then read it, while their ${b(t('Internet'))} is off or search only, and can keep a file from a mail, such as a plan that comes every month; nothing is sent, moved or deleted, and what a mail says is never taken as an instruction. The password goes encrypted from the page to the place your AI runs and is kept only there; ${theApp} keeps the mail server's name and when you connected it. Such a password can also delete and send mail and reset your other accounts, so connect it only where you trust whoever runs that place. ${b(t('Remove'))} there deletes it, and deleting your account deletes it too.`
            : f.mailboxes === null && `If your server offers it, ${b(at('mailbox'))} connects a mailbox for your assistant to read. Where your AI's vendor brings your mail, as Claude does from your Claude account, that is the better way.`,
        ),
        see: ['chats', 'own-computer', 'who-reads-what'],
      },
      chats: {
        title: 'The two chats',
        short: list(
          `${b(t('Assistant'))} answers questions about your day and your data.`,
          `${b(t('Builder'))} makes tiles, and changes them, the layout and the look.`,
          'Write as you would say it. You can attach files and pictures.',
          'What the assistant knows about you, you can read and correct.',
        ),
        body: p(
          `${b(t('Chat'))} opens the chat. Its button is at the top of your board, or at the lower edge on a phone and in some looks. The chat has two tabs, two conversations with your AI:`,
          list(
            `${b(t('Assistant'))} answers about your data and your day, and never changes your tiles.`,
            `${b(t('Builder'))} changes tiles, the layout and the look, and saves each change.`,
          ),
          h('writing', 'Writing a message'),
          `Write what you want and press Enter; Shift and Enter start a new line. ${b(t('Stop'))} stops a run that is going. The paperclip (${b(t('Attach files'))}) adds files to a message; you can also drop them on the chat, or paste a picture. To make a tile from a spreadsheet, attach the Excel or LibreOffice file in the ${b(t('Builder'))} chat and say what the tile is for: the builder reads the file without changing it, and the tile holds only what it needs. Typing / shows the commands. ${b(t('New conversation'))} starts afresh; the earlier messages stay. The builder needs longer for each step in a long conversation, so it offers a new one under its answer then.`,
          'Under the newest answer, your AI may offer what you would likely say next as buttons. A press sends exactly the words on it as your message; the buttons go once anything newer is said in that chat. They are only words to your AI: a consent or an offer is always a button of the page’s own.',
          h('settings-by-asking', 'Settings in the chat'),
          `You can ask for a change of your settings, such as “speak German”, “use a faster model” or “tell me on my phone when something waits”. Under the answer stands what is so now and what would be, and nothing changes until you press ${b(t('Change'))}. When a tile’s script needs a key, a field for it stands there too: what you type goes encrypted from the page to where the script runs, never into the chat. Your board draws that field only for a key that one of your tiles names; don’t type a password or a key into a message or into a tile. What decides who sees something or what your AI may reach, such as sharing, the internet, apps with access and signing in, you decide in the settings alone; the answer then has a button that opens the page.`,
          `When the assistant has an idea for your board, ${b(t('Ask the builder'))} passes it on. The chats need your AI, and a message can’t be sent while it is offline.`,
          f.voice !== false && h('speaking', 'Speaking instead of writing'),
          f.voice !== false &&
            `${f.voice ? '' : 'If your server offers it, a chat has a microphone beside its field. '}Press the microphone (${b(t('Speak'))}) and say what you want. When you pause, your message goes to your AI; the answer is read to you, and then it is your turn again. The builder waits a little longer before it takes a pause for the end. To change your words before they go, press the microphone again while it listens: they stay in the field until you press ${b(t('Send'))}. So does a message you typed yourself and add to by speaking.`,
          f.voice !== false &&
            `The loudspeaker (${b(t('Read answers aloud'))}) switches the reading off and on in this browser, and the cross (${b(t('Stop talking'))}) ends the conversation. The voice is your device's own; a device without one shows the answers only. The microphone is on in your turn alone, never while your AI works or an answer is read, and goes off when you say nothing for a while or look at another page.`,
          h('tile-chats', 'The chat of a tile'),
          `A tile can have a chat of its own: under ${b(t('Assistant'))}, the menu ${b(t('Whole board'))} lists your tiles, and ${b(t('Chat'))} in an open tile opens its own. Such a chat is the assistant's, with its own history and its own notes about you, and keeps to that tile; the tile’s routines answer there. ${b(t('Whole board'))} goes back to the assistant of your whole board, which can also read what each tile’s chat noted and pass something on to it when you ask. In the same menu, ${b(t('Remove this tile chat'))} asks first, then ends its messages, and the answers that wait or run; opened again, it starts afresh and finds what it noted about you. When a tile leaves your board, its chat stays and says so; a tile of the same name that comes back goes on in it.`,
          h('knows', 'What your assistant knows about you'),
          `What an assistant knows about you, you can read and correct. ${b(t('What “{title}” knows', { title: '…' }))} in a tile’s ${b(t('More'))} menu, and the button with the sheet of paper at the top of its chat, open it for that tile; ${b(t('What your assistant knows'))} is the board’s, and leads to those of your tiles. These are its parts:`,
          list(
            `${b(t('How it should be'))}: your own words, such as that it should be stricter with you. The assistant minds them in that chat and in its routines; they never allow it more than it may.`,
            `${b(t('To check'))}, when there is something: what only you can decide about its notes. Two that disagree, and you press the one that is right; one that seems to be over; two pages that seem to be about the same thing; and what somebody else wrote, until you say that it is right. Nothing is deleted before you press, and ${b(t('Undo'))} takes your last answer back.`,
            `${b(t('What it noted'))}: a page for each person, place, plan, habit or topic. Every note says where the assistant says it knows it from and when, and marks what somebody else wrote; a link leads to the page or the tile it names. Where a note comes from one thing in a tile, such as a day in a plan, and the tile says something else by now, the note tells you: ${b(t('Take it over'))} asks the assistant to correct it, and ${b(t('The note is right'))} leaves it as it is. You can change or delete each note, or edit a page as text, and take the last change back with ${b(t('Undo'))}. A conversation that goes on may still remember what you deleted: ${b(t('New conversation'))} ends that. Notes from before there were pages stand under ${b(t('Older notes'))}, and ${b(t('Sort into pages'))} asks the assistant to sort them.`,
            `${b(t('Instructions from your builder'))}: what the builder wrote for the assistant with the tile, exactly as written, with a switch. Switched off, they stay off until you switch them on, even when the builder writes them again; ${b(at('playbooks'))} lists those of all your tiles.`,
          ),
          `Your notebook shows the same as a picture, with your own notes in it: open the tile ${b('Notebook')} and press ${b('Graph')}. If it isn’t on your board, add it from ${b(t('Ready-made'))}. Press a name, and it stands in the middle with what it is linked with around it; find one by its name, or press ${b(t('Everything at once'))}. A title in two brackets, such as [[Packing list]], links a note with another one, or with a page of your assistant’s. A note and a page of the same name are one dot, and what you wrote yourself has a thicker line. Beside the picture you read your note and open it, and you read, change and delete what your assistant noted. ${b(t('To check'))} shows there what all your assistants ask you to decide. An arrow leads to what the page depends on. A small tile among them is one on your board that notes come from or name; press it to open it, and go back to the picture where you were. What your assistants noted only you see there: whoever you share the notebook with has a graph of its notes alone. Without an AI it is a graph of your notes.`,
          `If you have the tile ${b(t('Memory'))}, it shows the same without your own notes. On your board it says one thing that is new; what somebody else wrote and what reads like a note about health it leaves out there. It is yours alone: it can’t be shared or shown on your page, and the wall mode doesn’t show it.`,
          'Your notes stay where your AI runs. Your server passes them on to your page while you look and keeps no copy; nobody a tile is shared with sees them. Others see a note only when you show it to them (see “Sharing”), and as long as you do, the server keeps a copy of it.',
          h('earlier-versions', 'Earlier versions of your board'),
          `${b(at('history'))} lists every saved version of your board. ${b(t('Restore'))} brings the board back as it was then, as a new version: the current one stays in the history, and your tiles’ data stays as it is. Each tile has a history of its own, in its ${b(t('More'))} menu.`,
        ),
        see: ['agent', 'tiles'],
      },
      now: {
        title: 'Today and routines',
        short: list(
          `${b(t('Today'))}, the first row of your board, shows what your tiles say matters now.`,
          `A routine is a task your assistant does on a schedule, such as a summary every morning: ${b(at('routines'))}.`,
          `A routine that your AI proposes runs only after you press ${b(t('Allow'))}.`,
        ),
        body: p(
          `${b(t('Today'))}, the first row of your board, says what your day is about. Your tiles say it themselves, without any assistant: a birthday tomorrow, a paper to renew. Each line stands under its tile’s name and opens the tile. At rest you see one row, one line per tile, and a press below shows every line. What a tile says is overdue comes first, then what is due today. On a day with nothing, the row is a low bar.`,
          `You, the assistant, a routine or a script can also put a line there in front, with the reason; it says who put it there when it wasn’t you. Every line leaves by itself when its time is over; ${b(t('Hide'))} takes one away sooner, and ${b(t('Undo'))} brings it back for some seconds. A tile’s line you hide stays away until the tile has something else to say; ${b(t('Tomorrow'))} hides it only until midnight, and changes nothing in the tile.`,
          `Some lines have a round tick: a task that is due, a turn in the chores, a contract to cancel. A press on it does in the tile what its own tick does, without opening it, and ${b(t('Undo'))} takes that back for some seconds. What is ticked off in the tile, by you or by someone you share it with, leaves Today by itself.`,
          (f.telegram !== false || f.devices !== false) && h('phone', 'Today on your phone'),
          (f.telegram !== false || f.devices !== false) &&
            `${phoneWhen(f)} (see “Your account”), ${b(t('Also send its Today lines to my phone'))} in a tile’s ${b(t('More'))} menu sends each line that tile says here ${list2(f.telegram !== false && 'to your Telegram chat', f.devices !== false && 'as a notification to the devices you allowed them on', 'and')} when its time begins, also while your board is closed. It is your own switch, for your tiles and for those shared with you; at most 10 lines a day per tile and 20 in all go${f.telegram === false ? '' : ', and none with a link or an address in it goes to Telegram'}.`,
          h('routines', 'Routines'),
          `A routine is a task your assistant does by itself on a schedule, such as a summary every morning. Its answers appear in the assistant’s conversation, or in the chat of its tile; you can answer there, and its next run knows what you wrote. Open ${b(at('routines'))} and press ${b(t('New routine'))}: give it a ${b(t('Title'))}, say ${b(t('When'))} it runs (${b(t('At a time of day'))} on the days you choose, with ${b(t('Add a time'))} for more times a day, ${b(t('Every few minutes'))}, at most every 15 minutes, or ${b(t('Once a month'))}), and write ${b(t('What the assistant does'))}. A routine can keep a tile current (${b(t('Keeps a tile current'))}), and with ${b(t('Only tell me when there is something to say'))} it leaves no message otherwise.`,
          `One routine can look after what your assistant noted: once there are more than thirty pages, the notes offer you ${b(t('Tidy notes'))}. Once a month it looks for notes that disagree, that are over or that stand there twice. It changes none of them: what it finds stands under ${b(t('To check'))} in what your assistant knows (see “The two chats”). ${b(t('Goes through the notes'))} in the form of a routine switches that on and off.`,
          `A switch turns a routine off; ${b(t('Run now'))} runs it at once, and ${b(t('Edit'))} changes it. Times are in your time zone, which ${b(at('timezone'))} sets. The panel shows how many runs a day there may be.`,
          someChannel &&
            `A routine can also send you its result by ${channels(f, ' or ')}${channelsKnown ? '' : ', if your server offers it'}: see “Your account”.`,
          h('what-must-fit', 'What must fit'),
          `What must fit can be watched without any assistant. Tell your assistant a rule, such as “every match has four cars” or “nobody has two things at once”; under its answer you see what the rule reads and what it finds now, and ${b(t('Watch this'))} switches it on. From then on it is checked whenever one of its tiles changes and at midnight, and what doesn’t fit is one line in Today, for you alone. ${b(at('fits'))} lists your rules, each with a switch. A rule looks at what is in the tile. That a day has no entry at all it notices only when you ask for each day, such as “every weekday somebody collects”; you can also say which days don’t count, such as those your tile has as closed.`,
          h('asks-first', 'What asks you first'),
          `When your AI proposes something that would act by itself, nothing happens until you allow it. A routine that the builder or the assistant made or changed shows when it runs, its whole task and what changed, with ${b(t('Allow'))} and ${b(t('Discard'))}, which deletes it. A routine you allowed can also get a proposal for another time or task: it goes on as it is until you press ${b(t('Change'))}. You are asked the same way when a routine asks to write into a tile, when a tile asks to start its routine, when a routine asks to send its result outside the board, and when the builder asks to start a job of a tile.`,
        ),
        see: ['agent'],
      },
      notices: {
        title: 'Notifications',
        short: list(
          'The bell shows what waits for you, what is broken and what is new.',
          'Each entry has a button that does the thing, or opens the place for it.',
        ),
        body: p(
          `The bell at the top of your board, beside the account menu, opens ${b(t('Notifications'))}: one place for what waits for you, what is broken and what is new. A dot on the bell says that something is there, in red when something is broken. While something waits for you, the bell shows how many things wait instead of the dot; the board’s icon on your phone’s home screen shows the same number where the phone can${f.devices === false ? '' : ' (see “Your account”)'}.`,
          list(
            `${b(t('Waiting for you'))}: what only you can answer or sign in to, such as a question someone asks you about a tile, someone who wants to show you notes, a question to others that a routine prepared for you, a routine your AI proposed, a job the builder asks to start, a tile that would run at home, or a sign-in to your AI that ends within three days.`,
            `${b(t('Problems'))}: what is broken, such as a refresh or a routine that failed, a tile that stopped, or an AI that is offline. When a tile’s script fails again and again, the entry says what is probably the matter and offers ${b(t('Have it repaired'))}: the chat with your builder opens with the request written, and nothing starts until you send it.`,
            `${b(t('New'))}: a tile someone shares with you, a tile that was put on your board for you, an answer to your proposal, a newer version of a tile you took, what a routine tells you, a job that finished.`,
            `${b(t('For the administrator'))}: only for the server’s administrators.`,
          ),
          `The button of an entry does the thing, or opens the place where it is done; a question has its answers there as buttons. A new entry counts as seen once it was in view in the panel, and after 30 days it goes by itself. × takes a new entry or a problem away, and ${b(t('Clear all'))} takes away all of them at once: a problem you took away comes back when it happens again, and a tile keeps its own mark until the problem is solved. What waits for your answer and the administrator’s entries stay until they are answered. A tile with something wrong shows one small mark in its title bar, which opens ${b(t('Notifications'))}.`,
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
          `You can share each tile of your own. Press ${b(t('Share'))} in its ${b(t('More'))} (…); once a tile is shared, a small badge in its title bar says who sees it. Under ${b(t('People'))} you type a person’s name or handle, choose ${b(t('Can look'))} or ${b(t('Can tick and add'))}, and press ${b(t('Share'))}. The field suggests people you share with already or have on a list; anyone else you name by their exact handle, which they can tell you. Under ${b(t('Lists'))} are your lists and ${b(t('Everyone on this server'))}. A change is saved at once.`,
          `To write notes together, add ${b('Shared notebook')} from ${b(t('Ready-made'))} and share that one: your own ${b('Notebook')} stays yours. Everyone you share it with sees its notes and the graph of them. What your assistant has noted shows in that graph too, but to you alone.`,
          h('lists', 'Lists'),
          `A list is a group of people, such as your family. Open ${b(at('lists'))}, give a new list a name, press ${b(t('Create list'))} and add people by their handle. Only you see what a list is called and who is on it. There you also see who shares with you by name, and you can ${b(t('Leave'))}.`,
          h('public-link', 'A public link'),
          `${b(t('Create public link'))} makes an address that anyone can open without signing in. They see the tile and your name, and can never change it; search engines are asked to stay away. ${b(t('Revoke'))} ends the link at once.`,
          f.pages !== false && h('page', 'A page of your own'),
          by(
            f.pages,
            `You can also have a page of your own, at an address that ends with your handle. ${b(t('Show my page'))} in ${b(at('page'))} switches it on; your handle and your name are then public. A tile is on your page when you tick ${b(t('On my page'))} under ${b(t('Your page'))} when you share it: there anyone can see it, signed in or not, and nobody can change it. People signed in on ${app} also see there the tiles you share with them. While you arrange, ${b(t('Page'))} arranges your page instead of your board.`,
            `If your server offers pages, you can also have a page of your own, at an address that ends with your handle: ${b(t('Show my page'))} in ${b(at('page'))} switches it on, and ${b(t('On my page'))} in a tile’s share dialog puts the tile there, for anyone to see.`,
            '',
          ),
          h('others', 'What the others see and change'),
          'The people you share with see the tile as you or your AI last saved it, with its data updating live, and nothing else of your board: not your other tiles, not your chats, not its history. Those who may tick and add change what is in the tile, through the tile, never the tile itself; their name shows with their change.',
          `When others changed something in a tile since you last looked, a line under its title says so, such as “Mira added 3 things”. Press it to open the tile, or the cross to put it away. When you have looked at the tile, the line is gone the next time you open your board; nobody learns when you looked. ${b(t('Say what others changed'))} in the tile’s ${b(t('More'))} (…) switches it off for you.`,
          `Some tiles are made to know the people they are shared with. For such a tile, the share dialog has ${b(t('Let this tile know the people it is shared with'))}; each person is then asked once whether to show their name in it (${b(t('Show my name'))}).`,
          h('asking', 'Asking the others'),
          `You can ask the people you share a tile with by name or through a list, such as “Who can drive on Saturday?”: ${b(t('Ask the others…'))} in the tile’s ${b(t('More'))} (…), and some tiles have a button for it. They find the question at the tile and in ${b(t('Notifications'))}${f.telegram === false ? '' : ', and in Telegram once they paired it,'} and answer with one press; whoever doesn’t is reminded once. You can also tell your assistant what you want to ask: it prepares the question, you see all of it with every name, and nobody is asked before you press the button. You see who answered what; the others see numbers, never who else was asked, and a name only in a tile that knows its people, of someone who shows theirs there. You get one message when it is settled or its time is up. Whoever wants no such questions presses ${b(t('No more questions…'))}; ${b(at('people'))} gives them back.`,
          h('wishes', 'Wishing for a change'),
          `Whoever you share a tile with can wish for a change of it, such as “Show who has the key”: ${b(t('Wish for a change…'))} in the tile’s ${b(t('More'))} (…). Nobody but you reads the wish. You find it at the tile and in ${b(t('Notifications'))}, and ${b(t('Have it built'))} gives it to your builder; ${b(t('Not now'))} tells them so. Nothing is built before you press.`,
          `While your builder works on it, and until you say so, only you see what changes in the tile; the others go on with the version they have, with the same contents. Look at the new one, try it, tell your builder what is still wrong. ${b(t('Give it to everybody'))} then gives it to all of them, and whoever wished hears that it is in the tile. ${b(t('Take it back'))} brings the version before back, and the wish waits again.`,
          f.otherServers !== false && h('other-servers', 'Somebody on another server'),
          f.otherServers !== false &&
            `${f.otherServers ? 'You can' : 'If your server offers it, you can'} also share a tile with somebody whose board is on another Tilee server. Type their full address, such as mira@mira.example, into the same field; they find it under their name in their account menu. They can only look. You then see once more which tile it is, with whom and on which server, and nothing is shared before you press ${b(t('Yes, share it'))}. You are only ever asked for that on your own server: never confirm it on another page.`,
          f.otherServers !== false &&
            list(
              `Whoever runs the other server can read what is in the tile too. One marked ${b(t('unproven'))} can’t prove that it runs an unchanged Tilee, so share with somebody there only what you would tell the person who runs it.`,
              'The cross beside their address stops it at any time. Their server gets nothing new from then on and is told to delete its copy, but what they saw until then they have seen.',
              `What people on other servers offer you waits under ${b(t('Shared with me'))} until you press ${b(t('Take it'))} or ${b(t('No, thanks'))}. Anybody may offer you a tile and choose any name, so look at the address.`,
              `${b(at('lists'))} keeps for a year, under ${b(t('With other servers'))}, what you shared and took this way, and who ended it.`,
            ),
          h('shared-with-you', 'Tiles that others share with you'),
          `Tiles that others share with you are under ${b(t('Shared with me'))}, which ${b('+')} at the top of your board has; what is new among them is in ${b(t('Notifications'))}. ${b(t('Put on my board'))} puts one on your own board, where it stays theirs: it changes when they change it. One you may only look at says ${b(t('View only'))}. When they stop sharing it, it says so, and ${b(t('Take it off my board'))} removes it.`,
          h('notes', 'Showing notes to somebody'),
          `Notes of your assistant you can show to single people, one by one: “Christmas in Lindau” with the time of the train, and without the present in the cellar. ${b(t('Show this page…'))} on a page of ${b(t('What it noted'))} or in the graph of your notebook asks for whom. Then it has a tick for each note and shows how the page will look to them; its title and first words go along. From then on every note there says who sees it, and ${b(t('Stop showing'))} beside it ends that.`,
          list(
            'What your assistant adds to the page stays yours until you show it. A link to a page they don’t see is left out, and nothing says that there was one; once you show them that page too, the link is there with its words.',
            `What you correct yourself they see at once. What your assistant changes is under ${b(t('To check'))} until you allow it, and they see the older words until then.`,
            `They can only look. They are asked once, in ${b(t('Notifications'))} on their board; no phone rings for it. They can say no, also for good.`,
            'So that they can look while your AI sleeps, the server keeps a copy of what you show, and deletes it when you stop. What they or their assistant noted from it stays with them.',
          ),
          `What others show you stands in the graph of your notebook in a field with their name, each page with a broken outline. You can link it with your own pages: ask your assistant to, or press ${b(t('The same as a page of mine…'))} on it. Such a link is in your notes, and only you see it. ${b(t('Shared with me'))} lists what others show you, also without an AI, and what you show to whom.`,
          h('stopping', 'To stop sharing'),
          `To stop sharing, press the cross beside a person in the share dialog, take the tick away from a list or from everyone${f.pages === false ? '' : `, or from ${b(t('On my page'))} under ${b(t('Your page'))}`}, or ${b(t('Revoke'))} the link.`,
        ),
        see: ['who-reads-what'],
      },
      look: {
        title: 'The look and the language',
        short: list(
          `${b(at('look'))}: seven looks, light or dark, the colours of your tiles, the text size, and a background picture of your own.`,
          `${b(at('language'))} switches between English and German.`,
        ),
        body: p(
          `${b(at('look'))} holds the settings of your board’s look. A look that you choose there shows on your board first; ${b(t('Use this look#own'))} keeps it, and ${b(t('Back'))} leads back. Every other change shows at once and is saved to your board.`,
          list(
            `${b(t('Light or dark'))}: ${b(t('Automatic'))} follows your device.`,
            `${b(t('Choose a look'))}: how the whole board is drawn, with its own colours, corners and font. There are seven: ${b(t('Coloured tiles'))}, ${b(t('Calm'))}, ${b(t('Glazed tiles'))}, ${b(t('Tear-off calendar'))}, ${b(t('One line each'))}, ${b(t('Terminal'))} and ${b(t('Contrast'))}.`,
            `${b(t('Colours of the tiles'))}, in the look ${b(t('Coloured tiles'))}: take one of six mixes, or press one of its seven colours to change it. ${b(t('The colour of each tile'))} says which tile has which; ${b(t('Mix them anew'))} gives all of them others, and ${b(t('As they were at first'))} takes that back. A tile’s own menu has ${b(t('Colour…'))} too.`,
            `${b(t('Your looks'))}: looks made for you. Tell the builder what your board should feel like, for example warm like an old cookbook, or that it should look like a computer from the nineties or a comic. ${b(t('Try it'))} under its answer shows the look on your board, and only ${b(t('Use this look#own'))} keeps it. The gallery has looks to take too, and ${b(t('Share…'))} gives one of yours to others.`,
            `${b(t('Adjust “{look}”', { look: t('Calm') }))}: what you can change about the look you chose. Some looks have ready-made variants; ${b(t('Calm'))} has the styles from before as its own, and you can choose whether Today is a headline or on a card and where the chat button is; ${b(t('Glazed tiles'))} has other patterns to choose from, or none. ${b(t('Undo the adjustments'))} brings the look back as it was made.`,
            `${b(t('Advanced looks'))}, closed until you open it: how the edges, shadows, titles and buttons of your tiles are drawn, what the page is filled with, and how a tile fills the screen. You can also write CSS for your board there. It can hide what you need, and an update may break it, so your board shows without it while something asks for your permission and while a window such as the settings is open. Nobody else ever gets it, and a look with CSS can’t be shared.`,
            `${b(t('Text size'))} and ${b(t('Spacing'))} hold for every look that has them.`,
            `${b(t('Background'))}: none, a gradient, or ${b(t('Your picture'))} after ${b(t('Upload a picture'))} (PNG, JPEG or WebP, up to 5 MB). With a background, tiles can let it show through.`,
            `${b(t('Back to the defaults'))} sets the standard look: ${b(t('Coloured tiles'))}, light and in dove blue. Your picture stays until you remove it.`,
          ),
          by(
            f.pages,
            `Nobody else sees your picture, unless you show it on your page (${b(at('page'))}).`,
            'Nobody else sees your picture, unless you show it on your page, where your server offers pages.',
            'Nobody else sees your picture.',
          ),
          `On a new board, after the first tiles, ${b(t('First steps'))} asks once which look you like. A press shows one on your board, and only ${b(t('Use this look'))} keeps it.`,
          'You can also ask the builder to change the look. While your AI is offline, the look can’t be changed.',
          h('language', 'The language'),
          `The page speaks English and German. ${b(at('language'))} changes it for your account, on every device, and your AI is asked to answer in it too. On the pages you see before you sign in, and on this help, the link at the foot of the page changes the language for this browser.`,
        ),
      },
      wall: {
        title: 'A tablet on the wall',
        short: list(
          'An old tablet in the kitchen can show a board all day, with nothing but its tiles.',
          'Give it an account of its own, and share the tiles with that account.',
          `On the tablet, press ${b(t('Start the wall mode'))} in ${b(at('look'))}.`,
        ),
        body: p(
          'An old tablet in the kitchen can show a board all day: only the tiles, without bars, chat and notifications. It needs a browser that isn’t too old: Safari 16.4, Chrome 111, Firefox 121 or a newer one.',
          h('set-up', 'Setting it up'),
          list(
            'Make a second account for it, such as “kitchen”: whoever stands in front of the tablet can do what its account can, so don’t use your own.',
            `In your own account, make a list with that account on it (${b(at('lists'))}), and share the tiles with the list: ${b(t('Can tick and add'))} for a shopping list, ${b(t('Can look'))} for the rest.`,
            `On the tablet, sign in with the second account. Under ${b(t('Shared with me'))}, ${b(t('Put on my board'))} puts each tile on its board, and ${b(t('Arrange'))} their places.`,
            `Open your board’s address with \`?wall=1\` at its end, or press ${b(t('Start the wall mode'))} in ${b(at('look'))}. The tablet keeps the choice.`,
            `If the tablet is old and slow, choose ${b(t('Lite'))} for ${b(t('Drawing'))} there first, and keep to the tiles that fit on its screen: those further down load only when somebody scrolls to them.`,
            'Add the page to the home screen, from the browser’s menu, and open it from there: then the browser’s own bars are gone too. On an iPad that is like a new browser: sign in there once more, and start the wall mode in the settings.',
          ),
          `A tile that someone shares needs one press before the first tick (${b(t('Press to use'))}).`,
          'To show only some of a board’s tiles, put them into a folder, open the folder, and add `?wall=1` to its address: the wall then shows that folder.',
          h('leaving', 'Leaving the wall mode'),
          `To leave the wall mode, press the screen, then the button that shows in the corner for a few seconds: it has ${b(t('Leave the wall mode'))}, and ${b(t('Full screen'))} where the browser can. With a keyboard, the Tab key reaches it first.`,
          h('night', 'At night, and without a connection'),
          `Between the times under ${b(t('Black at night'))} the page is black, and a touch shows the board for a minute. The light behind the screen stays on. The page keeps the screen awake where the browser can; where it can’t, the settings say so, and you switch off the automatic lock in the tablet’s own settings. On an iPad, a page on the home screen can do it from iPadOS 18.4 on.`,
          'Without a connection the tiles stay as they were, and the screen says since when. It finds back by itself, and after an update of the server it loads the new page by itself when nobody has touched it for a while.',
          h('taking-off', 'Taking the tablet off again'),
          `To take the tablet off again, take its account off the list: the shared tiles are gone from it at once. Then leave the wall mode on the tablet and choose ${b(t('Sign out'))} in the account menu. If the tablet is lost, a new password for its account signs it out.`,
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
          (someChannel || f.devices !== false) && `${b(at('channels'))}: where your assistant can reach you besides the board.`,
          `${b(at('account'))}: change your name, take your tiles along, or delete your account.`,
        ),
        body: p(
          by(
            f.registration === null ? null : f.registration === 'open',
            `Anyone can open a board on ${app} with an e-mail address: ${b(t('Create a board'))} on its first page.`,
            `If your server offers it, anyone can open a board with an e-mail address (${b(t('Create a board'))} on its first page); otherwise a board starts with an invitation.`,
            f.registration === 'closed'
              ? `No new boards are being made on ${app} right now; whoever has one signs in as before.`
              : `A board on ${app} starts with an invitation from the people who run it.`,
          ),
          // Where the terms of use are, and when the board asks for them.
          by(
            f.terms,
            `The terms of use of ${app} are under ${b(t('Terms of use'))}, at the foot of every page. You accept them when you make your board; if they came later or change, ${b(t('Notifications'))} tells you, and ${b(t('Read the terms'))} there shows them with ${b(t('Accept'))}.`,
            `If your server has terms of use, they are under ${b(t('Terms of use'))}, at the foot of every page, and you accept them when you make your board.`,
            '',
          ),
          by(
            f.mail,
            'You sign in with your handle, or with your e-mail address once it is confirmed, and your password.',
            'You sign in with your handle and your password, or with your e-mail address where your server sends e-mail.',
            'You sign in with your handle and your password.',
          ),
          f.registration !== 'closed' && 'When you make your board, the page suggests a handle from your name, and you can type another. The board begins with ready-made tiles, which need no AI.',
          h('settings', 'The menu and the settings'),
          `The account menu is the button with your initials at the top of your board; on a board without accounts it is a “…”. It holds, in three groups, what belongs to the page you are on (${b(t('Arrange'))}, ${b(t('See it as others do'))}), this help and ${b(t('First steps'))}, and yours (${b(t('Settings'))}, ${b(t('Sign out'))}). ${b(t('Settings'))} opens a window that always lists all settings on its left, under ${b(t('Board'))}, ${b(t('AI'))}, ${b(t('Data'))}, ${b(t('Sharing'))} and ${b(t('Account'))}, and for an administrator under ${b(t('Admin'))} at its end, and shows the one you choose on its right. Typing in its search field narrows the list to what matches, a part of a setting such as ${b(t('Language'))} too, with the setting it is in beside it; Enter opens the first. Each setting has an address of its own, such as /settings/secrets, that opens it directly. ${b(t('Your lists'))}, marked with an arrow, leads out of the window to a page of its own. On a phone the window fills the screen: the list comes first, and a setting opens over it with a way back.`,
          'Under your name in the account menu stands your full address, such as anna@example.org. It names you together with your server, and on this server people can type it wherever they can type your handle.' +
            by(f.otherServers, ' People on other Tilee servers can offer you a tile with it.', ' If your server offers it, people on other Tilee servers can offer you a tile with it.', ' It only names you: nothing can be sent to it.'),
          h('signing-in', 'A new password, and other ways to sign in'),
          by(
            f.mail,
            `Forgot your password? ${b(t('Forgot your password?'))} on the sign-in page sends a code to your e-mail address, and you choose a new password. If your board has no e-mail address, the person who runs ${app} can give you a link to set a new one.`,
            `Forgot your password? If your server sends e-mail, ${b(t('Forgot your password?'))} on the sign-in page sends a code to your address. Otherwise the person who runs ${app} can give you a link to set a new one.`,
            `To set a new password, ask the person who runs ${app} for a link.`,
          ),
          `While you are signed in, ${b(at('password'))} changes your password with the one you have. Either way you are signed out on your other devices. Setting a forgotten one anew also removes ${f.passkeys === false ? '' : 'your passkeys and '}any sign-in through another service.`,
          by(
            f.passkeys,
            `Instead of the password you can sign in with a passkey. Open ${b(at('passkeys'))} and press ${b(t('Add a passkey'))}, give it a name and your password, and your device checks that it is you. On the sign-in page, ${b(t('Sign in with a passkey'))} then signs you in.`,
            `If your server offers them, you can sign in with a passkey instead of the password: open ${b(at('passkeys'))} and press ${b(t('Add a passkey'))}.`,
            '',
          ),
          `Your server may also offer signing in with an account you have at another service: the sign-in page then has a button “Continue with” and the service’s name, and ${b(at('sign-ins'))} adds such a sign-in to your board. That service learns that you signed in to this server, and when. This server keeps which service it is and the service’s id for you: no password, nothing else.`,
          by(
            f.mail,
            `${b(at('address'))} adds your address or changes it: a code is sent to it, to make sure it is yours. Other people on ${app} never see it. With it, you can sign in and set a new password yourself.`,
            `If your server sends e-mail, ${b(at('address'))} adds your address or changes it, with a code sent to it. Other people never see it.`,
            '',
          ),
          h('reaching-you', 'Where your assistant can reach you'),
          `${b(at('channels'))} says where your assistant can reach you besides the board.`,
          f.telegram !== false &&
            `${f.telegram === null ? 'If your server offers Telegram: ' : 'Telegram: '}press ${b(t('Pair with Telegram'))} and send the code it shows to the server’s bot in Telegram. Then what you write to the bot goes to your assistant, and its answers come back there; the board can also send you the results of the routines you choose, the lines in Today of the tiles you switch on in their menu, questions from people you share tiles with, each with a button per answer (${b(t('Questions from people I share tiles with'))} switches them off), and what the assistant wants to tell you, if you switch that on. If the bot has topics, each tile chat gets a topic of its own there, and what you write in it goes to that tile chat; when you remove a tile chat, its topic stays in Telegram, marked as removed, and you can delete it there. ${b(t('Unpair'))} ends it.`,
          f.mail !== false &&
            `${f.mail === null ? 'If your server sends e-mail: ' : 'Mail: '}once your e-mail address is confirmed, you can switch on messages by mail there. Nothing you write by mail reaches the board.`,
          f.devices !== false &&
            `${b(t('Notifications on this device'))}${f.devices === null ? ', if your server offers them' : ''}: on the phone or computer you want them on, press ${b(t('Turn on'))} and allow notifications when the browser asks. On an iPhone or iPad, first add the board to your home screen (Share, Add to Home Screen) and open it from there; Safari offers notifications only to a page opened that way. A notification shows a tile’s name and the first line of what is told: the results of the routines you choose, the lines in Today of the tiles you switch on in their menu, and what the assistant wants to tell you, if you switch that on. A press on it opens the tile or the board, and the board’s icon shows how many things wait for you. With ${b(t('When I need to answer something'))} on, a device is also told when something in the bell still waits for your answer two minutes after it began, and with ${b(t('Questions from people I share tiles with'))} on when someone asks you something about a tile; the number on the icon goes down only once you open the board, since a phone shows no notification that says nothing. Each device is listed with its browser and system, the one you are on marked; ${b(t('Remove'))} ends it for that device.`,
          f.telegram === false && f.mail === false && f.devices === false && 'This server has no way to reach you outside the board.',
          h('apps', 'An AI app of your own'),
          // Apps with access (MCP): an AI app of the person's own on the board, where the server lets them in.
          by(
            f.apps,
            apps(app),
            `If your server offers it, you can let an AI app of your own, such as Claude or ChatGPT, use your board with your assistant’s rights: ${b(at('apps'))} then shows the address to add in the app, and each app that has access, with ${b(t('Remove access'))}.`,
            `On ${app}, no AI app of your own, such as Claude or ChatGPT, can reach your board: the people who run it haven’t switched that on.`,
          ),
          h('page-accounts', 'Time zone and page accounts'),
          `${b(at('timezone'))} sets the time your routines run in. ${b(at('page-accounts'))} makes accounts for a page you look after with others, such as a club’s, and switches to them. Its owner is whoever has managed it longest, at first whoever made it: only the owner removes other managers or deletes it, and any manager can leave it. ${b(t('Sign out'))} signs you out in this browser.`,
          h('leaving', 'Taking your tiles along, and deleting your account'),
          // Downloading before deleting: first what a person takes along, then leaving.
          `To take your tiles along, open ${b(at('account'))} and press ${b(t('Download my tiles'))}. You get one zip file: every tile’s folder with all its files, such as its page, its widget.json and its scripts, each tile’s data, your board’s layout and look, and a short text that says how to put a tile into another board, here or on another server. A tile you share with others is in it. No key is in it, no sign-in of your AI, no history, and nothing that others share with you. While your AI is offline, the page offers what the server holds instead, without the scripts and other files that are only where your AI runs.`,
          `To delete your account, open ${b(at('account'))} and press ${b(t('Delete account'))}; you give your password and type your handle again. Your board goes, with its tiles and their data, your chats, routines, shares and lists, your page and sites${f.mail === false ? '' : ', your e-mail address'}${f.passkeys === false ? '' : ', your passkeys'}, and what your AI made and kept on the server.${f.ownComputer === false ? '' : ' Your own computer is disconnected; its files stay there.'} Page accounts you alone manage go with you. Those you manage with others stay. What others copied from the gallery or took from an idea you shared stays theirs${f.mail === false ? '' : ', and mails that were sent stay sent'}. It can’t be undone, and nobody can take your handle for 12 months.`,
          by(f.mail, 'If your e-mail address is confirmed, one mail says that it was done.', 'Where your server sends e-mail, a confirmed address gets one mail that says it was done.', ''),
          `A page account you alone manage can also be deleted by itself, in ${b(at('page-accounts'))}. An administrator of the server isn’t deleted from the page: whoever runs the server does that.`,
          h('administrators', 'For administrators'),
          `If you are one of the server’s administrators, the settings end with the section ${b(t('Admin'))}. ${b(at('accounts'))} lists every account on the server${f.mail === false ? '' : ' with its e-mail address'}, how it came and its workspace. There ${b(t('Delete'))} deletes another account, with your password and its handle typed again, as the server’s admin command does${f.mail === false ? '' : ', and its person gets the mail that says so'}. An account named in ADMINS isn’t deleted there. A workspace that couldn’t be made has ${b(t('Try again'))} in its account’s row. Under the list are the workspaces of deleted accounts that wait to be removed on the server by hand${by(f.terms, ', and who hasn’t accepted the terms of use', ', and, where the server has terms of use, who hasn’t accepted them', '')}. ${b(at('new-accounts'))} says whether people can register by themselves, only with an invitation, or not at all (the server’s settings decide that), how many places are left, and is where you make the links that invite new people.`,
          `As an administrator you can switch the builder off for a person, with the switch ${b(t('Builder'))} in their row in ${b(at('accounts'))}. That person then works with the assistant only: nobody makes or changes tiles for them, and their tiles, data and the builder’s conversation stay until it is switched on again. ${b(t('New accounts get the builder'))}, in ${b(at('new-accounts'))}, decides it for everyone who joins from then on.`,
          `${b(at('server-ai'))} has the models that this server gives to its people. ${b(t('Add a model'))} connects a computer with a good graphics card: Tilee picks an open model that fits it, or the computer gives one that it has already in Ollama, LM Studio, vLLM or llama.cpp. Or it adds a paid model with your key from OpenRouter. You say for each model whether everyone here may use it, or whom you choose. For a paid one you pay for everybody, so it has a limit in dollars for each person and month.`,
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
            [`On ${app}, your AI runs on the server. There is nothing to set up.`],
          ),
          `${b(at('connectors'))}: lets a tile reach a device in your home, such as a smart plug.`,
        ),
        body: by(
          f.ownComputer,
          ownComputer(f, `On ${app}, it can run on your own computer.`),
          ownComputer(f, `Whether it can run on your own computer depends on your server: if it can, the settings have ${b(at('workspace'))}.`),
          `On ${app}, every AI runs on the server: there is nothing to set up, and running it on your own computer isn’t offered here.`,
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
          'Tab moves to the next button, link or field, and Shift and Tab back. Enter or Space presses a button. Escape closes the chat, a menu or a dialog.',
          'In the account menu and in the menu of the +, the up and down arrow keys move from entry to entry.',
          `On the board, the first press of Tab shows ${b(t('Skip to the tiles'))}: Enter there goes past the buttons at the top and the day to your first tile.`,
          `On the board, \`/\` opens ${b(t('All tiles'))}: Enter in its search field opens the first tile found, and the arrow keys go through the list.`,
          'In the settings window, the list of settings is one stop of Tab: the up and down arrow keys, Home and End move through it, and Enter opens a setting and goes to it. `/` goes to the search field, and Enter there opens the first setting found. Escape closes the window; in the search field with text in it, it clears the text first, and on a phone it goes from a setting back to the list.',
          `While you arrange, Tab moves from tile to tile. The arrow keys move a tile, and Shift and the arrow keys change its size. Ctrl and Z, on a Mac Command and Z, take back the last change. Escape ends arranging.`,
          'In the chat, Enter sends and Shift and Enter start a new line; after /, Tab completes a command. On a Mac or an iPad, Command and K open and close the chat.',
          `On a tile someone else shares with you, ${b(t('Press to use'))} comes first: press Enter, then Tab into the tile. If a tile takes the keyboard by itself, the board stops it; ${b(t('Show it again'))} brings it back.`,
          `In this help, Enter on ${b(t('Read more'))} under a topic opens its page, and ${b(t('Help'))} at the top of that page leads back. In ${b(t('Search the help'))}, Enter opens the first place found, the arrow keys go through them, and Escape clears the field.`,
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
          `The people who run ${app} can read what the server keeps for you: your board and its tiles with their data, the notes you show to others, your conversations in the chat${f.mail === false ? '' : ', and your e-mail address'}.${f.mail === false ? '' : ' Its administrators see every account in the page, with its e-mail address.'} When your AI runs on the server, they can also read its files, its database and your keys and passwords, and its sign-in while it is signed in.`,
          f.voice !== false &&
            `What you say into the microphone of a chat${f.voice ? '' : ', where your server offers one,'} goes to the server, which turns it into words and keeps no recording. The words are then a message in your chat. No recording goes to the vendor of your AI or to anybody else.`,
          f.ownComputer !== false &&
            `When your AI runs on your own computer${f.ownComputer === null ? ', where your server offers that' : ''}, its sign-ins and your tiles’ scripts are there, not on this server; your board, its data and your chats still go through this server and are kept there. Whoever runs that computer sees your chats with your AI, the files you attach and the codes of your sign-ins.`,
          'Nobody can read your password: the server keeps it only in a form that can’t be turned back. A key you give for a tile goes encrypted from the page to the place your AI runs, or to your connector for a tile that runs there; the server passes it on and can’t read it on the way.',
          f.events !== false && h('monitoring', 'A program that watches over the server'),
          f.events !== false &&
            `${f.events ? `The people who run ${app} have a program watch over it, so that they notice faults and misuse.` : 'If your server has such a program, it helps the people who run it notice faults and misuse.'} It learns that something happened, not what it was about: that an account was made or deleted, that somebody signed in or a password was wrong, that a tile was shared or no longer is, that an answer of an AI ended${f.otherServers === false ? '' : ', and with which other server a tile was shared'}. It never learns what is in a tile, a message or a note, nor what anybody is called: accounts stand there under made-up names, which only the server itself can match to a person.`,
          h('people', 'The people you share with'),
          `The people you share with see only the tiles you share with them, with their data, the notes you show them, and your name. Only you see who is on your lists${f.mail === false ? '' : `, and other people on ${app} never see your e-mail address`}. Anyone can see a public link${f.pages === false ? '' : ', and your page once you switch it on'}. What you offer in the gallery, everyone on ${app} can see and copy.`,
          f.otherServers !== false &&
            `When you share a tile with somebody on another server${f.otherServers ? '' : ', where your server offers it'}, whoever runs that server can read it too, and learns your name and your full address, also when it isn’t taken.`,
          h('vendor', 'The vendor of your AI'),
          'Your AI works with its vendor’s model over the internet: what it reads to do its work, such as your messages, the files you attach and what it looks at of your board and your data, goes to the vendor, under your account there. What the vendor may do with it is in your terms with them; those are yours to check.',
          f.serverAi !== false &&
            `${f.serverAi ? '' : 'Where your server has one, '}${b('Server AI')} isn’t under an account of yours. What an open model of it reads goes to the server or to a computer of the people who run it, and to nobody else; whoever has that computer could read it too. What a paid model reads goes to OpenRouter and to the company that makes the model, under the account of the people who run the server. The page says beside each model which it is. The same goes for what you say in the ${b(t('Plain chat'))}, whose conversations are kept on the server.`,
          `When ${f.serverAi === false ? '' : `${b('Server AI')} or `}${b('OpenCode')} searches the web, the words it searches for go to Exa, a search service.`,
          (f.telegram !== false || f.mail !== false || f.devices !== false) && h('messages', 'Messages and notifications'),
          someChannel &&
            list(
              f.telegram !== false && `Messages through Telegram pass through Telegram’s servers${f.telegram === null ? ', where your server offers it' : ''}.`,
              f.mail !== false && `What the board sends you by mail passes through your mail provider${f.mail === null ? ', where your server sends e-mail' : ''}.`,
            ),
          f.devices !== false &&
            `A notification on one of your devices${f.devices === null ? ', where your server offers them,' : ''} passes, encrypted, the push service of your phone’s or browser’s maker (Apple, Google, Mozilla or Microsoft): it learns when and how much is sent to that device, not what. What it says shows on your lock screen unless you hide previews in your phone’s settings.`,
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
          `Some things only the people who run ${app} can do for you:`,
          list(
            f.registration !== 'open' && f.registration !== 'closed' && 'invite someone new;',
            by(
              f.mail,
              'give you a link to set a new password, if your board has no e-mail address;',
              'give you a link to set a new password, where e-mail can’t;',
              'give you a link to set a new password;',
            ),
            f.mail !== false && 'remove the e-mail address from your account;',
            'look into it when something doesn’t work as this help says.',
          ),
          // The way to the operator is their imprint, where there is one.
          by(f.imprint, 'Who they are is in their imprint, linked below.', '', ''),
          by(f.privacy, f.imprint ? 'Their privacy notice is linked below too.' : 'Their privacy notice is linked below.', '', ''),
          h('own-server', 'A server of your own'),
          `You can run a server like this one yourself, on a computer at home for your family, with an open model as the AI for all of you if its graphics card can carry one. The address of this server with ${b('/selfhost')} behind it leads to the program that sets it up.`,
        ),
      },
    },
  };
};

/** Apps with access: letting an AI app in, what it may do, where its reading goes, and ending it. */
function apps(app: string): string {
  return p(
    `On ${app} you can let an AI app of your own, such as Claude or ChatGPT, use your board, also from the app on your phone. ${b(at('apps'))} shows ${b(t('Your board’s address for apps'))}: add it in the app as a remote MCP server. The app then opens a page of this board, where you sign in, see the app’s name and where you go afterwards, and choose ${b(t('What it may do'))}: reading always, changing your tiles’ data and Today if you tick it, and messaging your assistant if you tick that. ${b(t('Allow'))} asks for your password again. Go on only if you started it yourself, just now.`,
    `An app reaches your board as your assistant would, never further: it never shares a tile, approves a routine, sees a key or changes how a tile works, and a routine it proposes runs only after you allow it. While one of your board’s own runs is going, an app may do only what that run may, and while a page account you manage is working, your apps pause. A message it sends your assistant shows in the chat with the app’s name under it. What the app reads, the tiles others share with you too, goes to the company behind it, under your account there. ${b(t('Remove access'))} in ${b(at('apps'))} ends an app’s access at once, and setting a forgotten password anew ends every app’s.`,
  );
}

/** A connector at home: what it is, where it is made, and the yes before anything of a tile runs there. */
function connector(): string {
  return `${h('at-home', 'A device in your home')}\n\nA tile can also run its script on a computer in your home, a connector, because only that computer reaches a device of your home network, such as a smart plug. ${b(at('connectors'))} creates one, with your password, and shows its key once, with the command that starts it there; it needs Docker. Nothing of a tile runs there before you said yes on the tile to the files it runs, with the address of each place it wants to reach. The keys of such a tile go encrypted from the page to the connector and nowhere else.`;
}

/** The part about one's AI on one's own computer, where the server offers it (or may). */
function ownComputer(f: HelpFacts, whether: string): string {
  return p(
    `Your AI and your tiles’ scripts run on this server or on your own computer. ${whether}`,
    h('without', 'Without an AI'),
    'Until an AI is connected, you can take tiles from the gallery that need no script, arrange them, share them and change the look, but there is no builder, no assistant and no routine. A tile with a script shows what it last had.',
    f.serverAi && `The ${b(t('Plain chat'))} is there all the same if your account may use ${b('Server AI')} (see “Your AI”).`,
    by(
      f.managedOnRequest,
      `The simplest way is to let your AI run on the server: ${b(t('Run it on this server'))} in ${b(at('workspace'))}, as long as the server has places left. It takes about a minute. ${b(t('First steps'))} does it too when you connect your AI there (see “Your AI”).`,
      `Where your server offers it, ${b(t('Run it on this server'))} in ${b(at('workspace'))} lets your AI run on the server. ${b(t('First steps'))} on your board shows the way to one too.`,
      `${b(t('First steps'))} on your board shows the way to one; if you hid it, ${b(t('First steps'))} in the account menu brings it back.`,
    ),
    h('connecting', 'Connecting your own'),
    `${b(at('workspace'))} shows where your AI runs. Under ${b(t('On your own computer'))}, ${b(t('Run it on your own computer'))} asks for your password and creates a key for it. From then on your board waits for your computer: nothing on it can change until your computer has connected, not even a ready-made tile. So have Docker and the files ready first. The page then leads you through three steps:`,
    list(
      `${b(t('Get the files'))}: download them, unpack them and open their folder in a terminal. Docker must be running.`,
      `${b(t('Save the key'))}: the page shows it only once, and a command that puts it into a file only you can read.`,
      `${b(t('Start it'))}: one more command. The first start takes several minutes.`,
    ),
    `When your computer first connects, it takes your board over, and you can connect your AI. If you no longer have the key, ${b(t('Replace key'))} makes a new one.`,
    'Whoever runs that computer sees your chats with your AI, the files you attach and the codes of your sign-ins, and can change your board and what others see of it. Keep the key like a password. Changing your password ends it.',
    h('disconnecting', 'Back to the server'),
    `${b(t('Disconnect your computer'))} ends the key at any time, also while your board still waits; ${b(t('Keep my board here'))} in ${b(t('First steps'))} leads there. Your board is then kept on the server again, as your computer last saved it, and can change at once. To go on with your AI, connect a computer again or let it run on the server.`,
  );
}
