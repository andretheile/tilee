# A workspace image that has the agents' real programs, for agents.spec.ts: a stand-in for their vendors'
# models stands in front of each, and in its home lies what it takes for a sign-in. A new workspace has its
# homes from here, so its person finds these agents signed in.
ARG WORKSPACE
FROM ${WORKSPACE}
USER root
COPY e2e/fixtures/real-cli /opt/real-cli
COPY e2e/journeys/agent /opt/journeys
RUN chmod -R u=rwX,go=rX /opt/real-cli /opt/journeys && chmod 0755 /opt/real-cli/start.mjs /opt/journeys/*.sh \
 && for name in agy codex copilot grok opencode; do ln -s start.mjs "/opt/real-cli/${name}" || exit 1; done
RUN login() { install -d -o "$1" -g "$1" -m 0700 "$(dirname "/home/$1/$2")" && printf '%s\n' "$3" > "/home/$1/$2" && chown -R "$1:$1" "/home/$1" && chmod 0600 "/home/$1/$2"; } \
 && login agy .gemini/antigravity-cli/antigravity-oauth-token '{"token":{"access_token":"none","refresh_token":"none"}}' \
 && login codex .codex/auth.json '{"OPENAI_API_KEY":"none"}' \
 && login copilot .copilot/config.json '{"loggedInUsers":[{"host":"https://github.com","login":"nobody"}],"copilotTokens":{"https://github.com:nobody":"none"}}' \
 && login grok .grok/auth.json '{"access_token":"none"}' \
 && login opencode .local/share/opencode/auth.json '{"openrouter":{"type":"api","key":"none"}}'
ENV PATH=/opt/real-cli:/usr/local/bin:/usr/bin:/bin
