# Claude Code tool image. It holds tools only: no credentials, no keys.
# kubectl and Claude Code are pinned. The base image and Debian packages
# can pick up newer versions on a rebuild.


FROM node:24-bookworm-slim
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
      curl \
      ca-certificates \
      git \
      jq \
      less \
      openssh-client \
      ripgrep \
      tini \
      tmux \
  && rm -rf /var/lib/apt/lists/*

ARG KUBECTL_VERSION=v1.36.2

RUN curl -fsSL -o /usr/local/bin/kubectl "https://dl.k8s.io/release/${KUBECTL_VERSION}/bin/linux/amd64/kubectl" \
  && curl -fsSL -o /tmp/kubectl.sha256 "https://dl.k8s.io/release/${KUBECTL_VERSION}/bin/linux/amd64/kubectl.sha256" \
  && echo "$(cat /tmp/kubectl.sha256)  /usr/local/bin/kubectl" | sha256sum --check \
  && chmod 0755 /usr/local/bin/kubectl \
  && rm /tmp/kubectl.sha256

# Part 3: Claude Code, installed at a fixed version
ARG CLAUDE_CODE_VERSION=2.1.332

RUN npm install -g "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}" \
  && npm cache clean --force

# These settings live outside the home folder and belong to root,
# so a session in the container can't change them.
COPY managed-settings.json /etc/claude-code/managed-settings.json

# The container's filesystem is read-only, so Claude can't update itself.
# To upgrade, change the version above and build a new image tag.
ENV DISABLE_AUTOUPDATER=1 \
    LANG=C.UTF-8

# Part 4: run as an ordinary user and stay idle until someone connects
# 1000 is the base image's "node" user. Kubernetes needs the number to be
# able to tell that it isn't root.
USER 1000:1000
WORKDIR /home/node

# tini passes on stop signals and cleans up finished processes.
ENTRYPOINT ["tini", "--"]
CMD ["sleep", "infinity"]
