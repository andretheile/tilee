/** Every address that can be asked for, with `x` for what is made up of it: the page's and the tiles'. */
export const ADDRESSES = {
  shell: `/api/x /api/admin/x /api/admin/accounts /api/admin/accounts/x /api/admin/accounts/x/deletion /api/admin/new-accounts /api/admin/workspace-removals/x
    /api/agents /api/agents/x/check /api/agents/models /api/asks /api/asks/x/x/people /api/assets /api/board /api/channels /api/chat /api/chat/tiles
    /api/chat/uploads /api/check /api/codes /api/codes/x /api/codes/current /api/connector/refresh-status /api/connector/tiles
    /api/connector/tiles/x/files /api/connector/triggers /api/connectors /api/connectors/x/tiles/x /api/connects /api/data/x /api/db
    /api/db/assistant-grants /api/events /api/explore /api/files /api/gallery/x /api/gallery/ideas /api/health /api/history /api/imprint
    /api/intakes/x /api/invites/x /api/jobs /api/kept /api/library /api/library/x /api/library/prepared/x /api/library/standing/x
    /api/library/updates/x /api/lists /api/me /api/me/address /api/me/address/x /api/me/ask-stops /api/me/embed-hosts /api/me/identities
    /api/me/page /api/me/people /api/me/storage /api/me/workspace /api/me/workspace/left /api/notes/shown /api/notes/wishes /api/notices /api/now
    /api/onboarding /api/page-accounts /api/pages/x /api/pages/x/data/x /api/pages/x/events /api/passkeys /api/password-reset
    /api/password-resets/x /api/people/x/x /api/playbooks /api/privacy /api/probe/x /api/probe/x/away /api/projects /api/projects/x/settings
    /api/proposed /api/proposed/x /api/provisioner /api/provisioner/x /api/public/x /api/public/x/events /api/publish/x /api/push-addresses
    /api/push/x /api/routines /api/rules /api/scripts/x /api/secrets /api/shared /api/shared/x/x/data /api/shares /api/shares/log /api/shown-notes
    /api/signin/oidc/x/callback /api/signin/options /api/signup /api/signup/x /api/signup/handle /api/signup/identity /api/sources /api/talks
    /api/talks/events /api/talks/x /api/terms
    /api/widgets/x/history /api/widgets/x/contents /api/workspace/agent-access /api/workspace/arrange /api/workspace/asks
    /api/workspace/asks/people/x/x /api/workspace/asks/people/x /api/workspace/checks/x/probe /api/workspace/files /api/workspace/files/x
    /api/workspace/handover /api/workspace/offers /api/workspace/projects /api/workspace/publish/x /api/workspace/refresh-status
    /api/workspace/scripts/x /api/workspace/secrets
    /api/workspace/shared-with-me /api/workspace/shares /api/workspace/shown-notes /api/workspace/sites /api/workspace/talks
    /api/workspace/talks/x /api/workspace/tile-runs
    /api/workspace/triggers /api/workspace/uploads/x /api/wishes /chat.webmanifest /index.html /manifest.webmanifest /p/x /x`.split(/\s+/),
  widgets: `/x /a/x/x /ajax/libs/x /f/x /gh/x /l/x /l/x/ /npm/x /p/x /p/x/ /probe/x /s/x /s/x/ /site/x /site/x/x/x/x /site/x/x/x/x/x
    /sites/x /sites/x/x /sites/x/x/x /v/x /v/x/ /w/x/x /w/x/x/`.split(/\s+/),
};
