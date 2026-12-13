# Chat PRs

Standalone Hermes Desktop plugin. Use **PRs** in the composer or **Cmd/Ctrl+K → Show pull requests in this chat** in any chat, even an empty one. When the focused chat mentions a GitHub pull request, a clickable summary appears on the right above the input. It shares the row with follow-up actions when there’s room. Open and draft PRs come first. Select a PR to open it on GitHub.

## What counts

- GitHub.com `/pull/<number>` URLs in user and assistant messages, including Markdown, file links and comment anchors. Duplicate references collapse by repository and number.
- `owner/repo#number` in a message, only if GitHub confirms it is a pull request. Bare numbers are ambiguous and ignored.
- Terminal output consisting of one PR URL, or PR links in successful `gh pr create` output. General tool logs and search results do not count. A branch alone does not associate a PR. Add an omitted PR by sending its URL in the chat.

The plugin reads the focused conversation via `session.transcript` and follows its incremental cursor. It does not persist copies of messages or PR data. It uses the Desktop API bridge for the existing read-only `GET /api/git/github-pr` preview on the chat's owning gateway and profile. Only the repo and PR number go to GitHub. Requires a recent Desktop and gateway with that endpoint; uses the gateway's GitHub access for private repos. No agent tools, credential configuration or GitHub writes.

While the chat is active, statuses recheck every five minutes. Retry with the refresh control; the gateway can still return cached previews (normally 5 minutes for open/draft, 30 minutes for merged/closed). Unresolved explicit links stay clickable. Up to 20 references are looked up initially; choose **Show earlier references** for additional groups.

## Install or update

In **Hermes Market → Plugins → Install from Git**, enter `https://github.com/rewbs/hermes-chat-prs`, review the plugin and install it. Git on the Desktop machine needs access to the repository.

For a manual install, use **Open Desktop plugins folder**, create a directory named `chat-prs` and copy [plugin.js](plugin.js) into it. If you already have a manual copy, update that file instead of installing a second copy. No build or package installation is needed.

Run **Reload desktop plugins** from the command palette if the watcher misses it. Disable Chat PRs under **Hermes Market → Plugins** to turn it off.

## Tests

Run `node --test plugin.test.mjs` with Node 25 or 26.
