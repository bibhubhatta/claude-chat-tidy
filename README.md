# Claude Chat Tidy

A userscript that adds a full-screen organizer to claude.ai for working with many chats at once: find them, move them into projects, rename, export and delete them in bulk, and delete projects you no longer need.

It runs inside the claude.ai page and uses the session you're already signed in with. No password or session key is copied anywhere, and nothing is sent anywhere except claude.ai itself. Exports and backups download straight to your computer.

> **Unofficial.** It calls claude.ai's internal web API, the same calls the claude.ai web app makes. Anthropic doesn't document or support that API, it can change without notice, and automated use of claude.ai may conflict with its terms of service. Use it on your own account, at your own risk. When a call fails, the organizer stops and shows the error rather than guessing. Not affiliated with or endorsed by Anthropic.

## Install

1. Install a userscript manager in your browser: [Tampermonkey](https://www.tampermonkey.net/) or [Violentmonkey](https://violentmonkey.github.io/). In Chrome, Tampermonkey also needs **Allow User Scripts** turned on in its extension details ([Tampermonkey FAQ](https://www.tampermonkey.net/faq.php?q=Q209)).
2. In the manager's dashboard, create a new script, replace its contents with [`claude-chat-tidy.user.js`](claude-chat-tidy.user.js), and save.
3. Reload claude.ai. An **Organize chats** button appears in the bottom-right corner.

To update, paste the new version of the file over the old one.

It's written for Chrome. Firefox hasn't been tried: userscripts there make requests differently, and claude.ai may refuse them.

## Use

Open the organizer with the **Organize chats** button, **Alt+Shift+O**, or the userscript manager's menu.

- **Browse:** the sidebar lists All chats, No project, Starred and each project with its chat count. Projects shared with your organization are tagged **Shared**. If your account has Cowork projects, they're listed under **Cowork projects**. A Cowork project holds threads rather than chats, so opening one shows no chats, just a link to it in claude.ai. If the Cowork list can't be loaded (it comes from a separate, beta part of claude.ai's API), the sidebar says so and everything else works as before.
- **Find:** search titles (press **/**), show chats not used in 30, 90, 180 or 365 days, and sort by last used, least recently used, newest or title. If you have more than one account (for example personal and team), switch between them at the top.
- **Preview:** click a chat to read its first messages without leaving the organizer. **↗** opens it in a new tab.
- **Select:** tick chats, **Shift**-click a second box to select the range between them, **Ctrl**/**Cmd**-click a row to toggle it, or **Select all shown**. The counter tells you when some selected chats are hidden by the current filter.
- **Act on the selection:**
  - **Move to project:** pick a project, or create a new one (private by default).
  - **Remove from project:** the chats stay, under No project.
  - **Rename:** one chat at a time.
  - **Export:** a .zip of Markdown (easy to read), JSON (everything claude.ai returns), or both.
  - **Delete:** lists every chat it will delete before you confirm, and downloads a backup first unless you untick it.
- **Drag to move:** drag a chat onto a project in the sidebar to move it there, or onto **No project** to take it out of its project. Dragging a ticked chat moves every selected chat; dragging any other chat moves just that one. Archived projects don't take drops. Dropped outside the organizer, for example into a notes app, the chats arrive as links.
- **Right-click** a chat for the same actions as the toolbar, plus **Open in new tab**. As with dragging, right-clicking a ticked chat acts on every selected chat, and right-clicking any other chat acts on just that one without changing the selection. Right-click a project in the sidebar to open it in claude.ai or delete it. The **↗** link keeps the browser's own menu, for copying a chat's address.
- **Delete a project:** open it in the sidebar and use **Delete project** above the list. claude.ai deletes a project together with its chats, instructions and knowledge files, so you choose what happens to its chats:
  - **Keep them** (the default): they're moved to No project first.
  - **Delete them with the project**, with a backup downloaded first unless you untick it.

  The button is off for projects someone else owns. **Open in claude.ai** takes you to the project page, where you can download knowledge files first.
- **Esc** closes a dialog, then the preview, then the organizer.

## Safety

- Bulk changes run one request at a time with short pauses. If claude.ai asks to slow down (429), the organizer waits and retries.
- **Stop** ends a run after the current step. Nothing after that point is changed.
- A run stops at once if claude.ai answers that you're signed out (401/403), and after 3 failures in a row.
- After a move or delete, the organizer reads the chat list again. It reports any chat that didn't end up where it was sent, and any deleted chat that's still listed.
- With **backup first** on, a chat whose backup fails is not deleted.
- Moving chats into a shared project needs an extra confirmation, because people in that project may be able to see them.
- A project is deleted only after a fresh read of your chat list shows that every chat still in it is one you agreed to delete (and, with backup on, one in the backup). So a chat that was added from another tab, or that failed to move out, stops the delete instead of being lost with the project.
- Deleting a shared project warns that it disappears for everyone, along with any chats other people started in it. The organizer can't see or keep those chats.

## First run on your account

The calls for listing chats and projects, creating a project, moving chats into a project and deleting a chat were tried against claude.ai before this was written. Renaming and removing a chat from a project follow calls recorded by another open-source tool. Deleting a project follows the call other projects that reimplement claude.ai's server handle. None of those three has been tried here yet. Go through these once, in order:

1. Open the organizer. The chat count and project counts should match claude.ai.
2. Preview a chat, then export it, and open the downloaded Markdown file.
3. Create a test project from the sidebar (**+ New**). Move one chat into it and check in claude.ai that it's there. Then **Remove from project** and check again.
4. Rename a chat and check the new name in claude.ai.
5. Start a throwaway chat in claude.ai, reload the organizer, and delete it with backup on.
6. Delete the test project from step 3, now empty, and check in claude.ai that it's gone.
7. Make another test project with one throwaway chat in it, and delete the project with **Keep them**. The chat should end up under No project.

## What it doesn't do (yet)

Starring, archiving, claude.ai's sidebar groups, and renaming projects aren't included. Each needs one more internal call. To capture one: open DevTools on claude.ai (Network tab, filter `api`), do the action once by hand, and copy the request.

## Development

Prerequisites: [mise](https://mise.jdx.dev/).

```sh
mise install                                  # Node and pnpm, as pinned in mise.toml
pnpm install
pnpm exec playwright install chromium         # browser for the tests
pnpm test                                     # browser tests against a mock claude.ai
pnpm dev                                      # mock claude.ai at http://127.0.0.1:8790 (set PORT to change)
```

`pnpm dev` serves a stand-in for claude.ai with sample chats, so you can try the organizer without touching a real account. The tests start their own copy of it, drive the organizer in headless Chromium, and check the exact API calls it makes.

| File | What it is |
|---|---|
| `claude-chat-tidy.user.js` | The userscript, the only file you install |
| `tests/mock-server.mjs` | The mock claude.ai: fixture data, the endpoints the script calls, failure and delay injection |
| `tests/organizer.spec.mjs` | Browser tests |
