# Private GitHub repos for the local agents: design

**Date:** 2026-12-30 · **Status:** approach and owner (my personal account) chosen by me 2026-12-30

## What I want

My local agents can create repositories on my GitHub account and push to them. Only private ones, ever.

## Approaches

| | For | Against |
|---|---|---|
| A. Give the agents a GitHub token | Simple | GitHub has no "private only" token. The same permission also makes repos public and deletes them, and the agents could read the token |
| B. A free organization that owns the repos, plus the gatekeeper | A leaked token only reaches the agents' repos | The repos aren't under my name |
| **C. My personal account, plus the gatekeeper (chosen)** | The repos are under my name | The gatekeeper's token could change all my repos, so it has to be guarded well |

## The gatekeeper

An addition to the gate in the `code` container ([design](2026-12-30-code-workspace-design.md)), which runs as its own user. It alone holds the token. It offers these things and nothing else:

| Request | What it does |
|---|---|
| `POST /repos` with a name and a description | Creates a repo with `private: true`, checks that GitHub's answer says private, and writes the repo's number in its list |
| `GET /repos` | Names of the repos in its list |
| Git fetch and push under `/git/<name>.git` | Passes them on, after asking GitHub each time: is this repo's number in the list, is it mine, is it still private? If not, it refuses |

- It keeps the list in its own folder, by GitHub's number, so a renamed repo or another repo with a reused name does not get in.
- Names: lower-case letters, digits and hyphens. At most 5 new repos a day and 50 in all.
- No path from a request ever becomes part of a GitHub address, except a name that passed the check. Redirects are refused.
- It logs what it did and never the token.

## Limits around it

- It listens on `127.0.0.1` in the container only. The agents run as another user, without sudo, and can not read its files.
- The token is a fine-grained one that I make: owner `jaydendh`, all repositories (new repos must be included), Administration and Contents read and write, an expiry date. **Not** Workflows, so an agent's push can't add GitHub Actions.
- The token can do more than the gatekeeper offers. If the gatekeeper has a hole, all my repos are at risk, Homelab too, and Argo CD deploys Homelab's `main`. A branch rule on `main` that asks for a pull request makes that harder, but a token with Administration can change such rules.
- An agent can push anything it can read to a private repo, including the Open WebUI key. The editor's own rule still applies: it asks before it runs `git push`.

## How I know it works

- Tests against a fake GitHub: asking for a public repo still makes a private one; a repo that isn't in the list, was made public, or belongs to someone else is refused for fetch and push; strange names and paths are refused; the token appears in no answer and no log.
- For real: an agent creates a repo, pushes, and I see it on GitHub as private. A push to Homelab through the gatekeeper is refused.
