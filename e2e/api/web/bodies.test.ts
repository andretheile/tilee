// A request's body has an end that the server sets: a body beyond it is refused before it is kept.

import { beforeAll, describe, expect, it } from 'vitest';
import { createWorld, type World } from '../support/world.ts';

let world: World;
beforeAll(async () => {
  world = await createWorld();
  await world.addUser('alice');
});

describe('a body that is too large', () => {
  // Each of another part of the server: as nobody, as a person and as a workspace.
  it.each([
    ['nobody', 'POST', '/api/session'],
    ['nobody', 'POST', '/api/signup'],
    ['person', 'POST', '/api/me/terms'],
    ['person', 'PUT', '/api/me'],
    ['person', 'PUT', '/api/me/page'],
    ['person', 'PUT', '/api/layout'],
    ['person', 'PUT', '/api/shares/todo'],
    ['person', 'POST', '/api/lists'],
    ['person', 'POST', '/api/routines'],
    ['person', 'POST', '/api/chat/messages'],
    ['person', 'PUT', '/api/agents/active'],
    ['person', 'PUT', '/api/playbooks/notes'],
    ['person', 'POST', '/api/sources'],
    ['workspace', 'PUT', '/api/workspace/agents'],
    ['workspace', 'PUT', '/api/workspace/secrets'],
    ['workspace', 'PUT', '/api/workspace/usage'],
  ])('is refused to a %s at %s %s', async (who, method, path) => {
    const body = { padding: 'x'.repeat(2 * 1024 * 1024) };
    const { status, body: refusal } = await world.api(method, path, { ...(who === 'person' ? { as: 'alice' } : who === 'workspace' ? { token: 'alice' } : {}), body });
    expect([status, refusal.error?.code]).toEqual([413, 'payload_too_large']);
  });
});
