# Homelab

This repository is public. Never commit IP addresses, tokens, passwords or private keys.

## Inside the claude-code pod (the "homelab" session in the Claude app)

- To restart an app or clear a stuck pod, delete its pod: `kubectl delete pod <name> -n <namespace>`. Do one at a time, then check that the new pod is Ready.
- That is the only direct change allowed. `rollout restart`, `scale`, `edit` and `apply` are refused on purpose. Do not look for a way around it.
- Before deleting the `claude-code` pod, say that this chat will drop.
- For any other change: run `git fetch`, make a branch from `origin/main`, commit, push, and give me this link: `https://github.com/jaydendh/Homelab/compare/main...<branch>?expand=1`. I open and merge the pull request, and Argo CD deploys it.
