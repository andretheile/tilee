# The workspace image with the stand-in agent programs first on its search path (they answer in the
# real programs' formats and never reach a vendor) and, in /opt/journeys, what a journey has its
# agent do (e2e/journeys/agent/).
ARG WORKSPACE
FROM ${WORKSPACE}
USER root
COPY runner/test/fixtures/fake-cli /opt/fake-cli
COPY e2e/journeys/agent /opt/journeys
RUN chmod -R u=rwX,go=rX /opt/fake-cli /opt/journeys \
 && chmod 0755 /opt/fake-cli/claude /opt/fake-cli/codex /opt/fake-cli/grok /opt/fake-cli/agy /opt/fake-cli/copilot /opt/journeys/*.sh
ENV PATH=/opt/fake-cli:/usr/local/bin:/usr/bin:/bin
