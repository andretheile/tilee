// What a site in a frame may do.

/**
 * The sandbox of a site in a frame: on the page's frame of it (a tile
 * and the full view, the owner's and everyone else's) and in the policy of the owner's address,
 * which is never a page of its own. Its scripts run, a form's submit handler runs (the policy sends
 * it nowhere), a link opens in a new tab as an ordinary page of its own site. Never same-origin,
 * never the top window, and no download: in a frame a file would land on the person's machine
 * without their asking. A frame's sandbox and its document's
 * policy both apply, so a download is refused in every frame whatever the policy says.
 */
export const SITE_FRAME_SANDBOX = 'allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox';
