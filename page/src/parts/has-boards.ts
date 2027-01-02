// Whether people have boards on this server. One without them is the plain chat alone (`BOARDS=off`): the hub says so in
// the page's document, so that the page knows it before it asks for anything, signed in or not.

export const hasBoards = typeof document === 'undefined' || document.querySelector<HTMLMetaElement>('meta[name="boards"]')?.content !== 'off';
