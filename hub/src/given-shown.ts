// A widget's picture given, replaced or removed reaches every frame of that widget that is open.
// The revision a page knows of the widget has its pictures folded in (given-files.ts,
// shownRevision); this tells each of them the new one, as a new commit of the widget does
// (shares.ts, afterPublishedUpload): the owner's board for each
// view the widget is in, the boards it is shared with, its public link and the owner's page. A frame
// whose revision changes is made anew, and its document carries the new addresses.

import { refOf } from './account-ids.ts';
import type { HubContext } from './context.ts';
import { shownRevision } from './given-files.ts';
import { audienceOf } from './shares.ts';

export async function picturesChanged(ctx: HubContext, owner: string, widget: string): Promise<void> {
  const server = ctx.server;
  if (!server) return;
  for (const view of ['draft', 'published'] as const) {
    const found = (await server.snapshots.get(owner, view))?.snapshot.widgets[widget];
    if (found) ctx.bus.publish(owner, { event: 'widget', data: { name: widget, revision: shownRevision(server.givenFiles, owner, widget, found.revision), view } });
  }
  const published = server.snapshots.current(owner, 'published')?.snapshot.widgets[widget];
  if (!published) return;
  const revision = shownRevision(server.givenFiles, owner, widget, published.revision);
  const ref = refOf(server.db, owner, widget);
  for (const viewer of audienceOf(ctx, owner, widget)) ctx.bus.publish(viewer.user, { event: 'shared-widget', data: { ref, revision } });
  const link = server.sharing.audience(owner, widget).public;
  if (link) server.publicBus.publish(link.hash, { event: 'widget', data: { revision } });
  server.pageBus.publish(owner, { kind: 'widget', name: widget, revision });
}
