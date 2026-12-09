# Prompt links

A prompt link opens T3 Code with a prefilled draft—useful for sharing prompts or adding one-click fixes in pull request comments.

Links **never** auto-send or change your permission mode, branch, or worktree. They only open a draft for you to review and send.

## Create a link

- **From the composer**: Open the command palette and choose **Copy prompt link** (or **Copy prompt link with repo and model** in a project with a recognized source control host).
- **From a sent message**: Click **Copy prompt link**.
- **By hand** (URL-encode the prompt, e.g. with `encodeURIComponent`):

```text
https://app.t3.codes/new?prompt=Rate%20my%20swearing
https://app.t3.codes/new?prompt=Fix%20the%20build&repo=owner/name&provider=codex&model=gpt-5.5
https://app.t3.codes/new?pr=owner/name/123&prompt=Fix%20the%20failing%20check
```

| Parameter  | Description                                                       |
| ---------- | ----------------------------------------------------------------- |
| `prompt`   | Draft text (up to 8,000 characters). Required unless `pr` is set. |
| `repo`     | Repository: `owner/name` on GitHub, or a repository URL.          |
| `provider` | Provider ID (e.g. `codex`, `claude`).                             |
| `model`    | Model ID or name for that provider.                               |
| `pr`       | Pull request: `owner/name/123` on GitHub, or a pull request URL.  |

## How links open

Opening a link on `app.t3.codes` asks whether to use the desktop/mobile app, the current browser, or the download page (**Remember my choice** skips this next time).

- **No `repo`**: Opens a no-project draft on your last-used machine.
- **`repo`**: Opens in your most recent project for that repo (or offers **Clone** / **Use without project**).
- **`provider` / `model`**: Applied if configured; otherwise falls back to your default with a notice.
- **`pr`**: Opens the thread linked to that PR, or prepares a new worktree draft on the PR branch after you confirm checkout.
- **Thread prompt link** (`https://app.t3.codes/<environment>/<thread>?prompt=…`): Prefills that thread's composer (asks before overwriting an existing draft).

`repo` and `pr` URLs work on any source control host T3 Code supports, such as GitLab or Bitbucket Cloud. Links to other hosts are refused, and a repository off GitHub is always shown with its host.

T3 Code strips invisible characters (such as zero-width and hidden tag characters) and warns you if a prompt contained them.

## Share a thread

Right-click a chat in the sidebar and choose **Copy > Link to chat**. This copies
`t3code://thread/<threadId>`. Open it from Notes, Messages, or email on a Mac to bring
T3 Code forward and open that chat, launching the app if needed. `t3code://chat/<threadId>`
also works. The chat must exist on exactly one connected environment. Archived chats
open read-only with **Restore**; missing chats show a short message.

Agent links such as `t3-thread://v2/<environmentId>/<threadId>` open inside T3 Code.
Existing hosted links still work. Pasting a copied chat into a composer preserves its
environment as a reference chip.

`t3code://section/<sectionId>` opens the sidebar at that section and expands it and its
parent. It does not change the section's saved collapse setting.
