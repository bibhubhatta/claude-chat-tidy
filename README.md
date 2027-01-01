# Claude Chat Tidy

A userscript that adds a full-screen organizer to claude.ai for working with many chats at once: find them, move them into projects or sidebar sections, go through them one by one, import them into Cowork projects, pin, mark as unread, rename, export, archive and delete them in bulk, convert projects into Cowork projects, and delete projects you no longer need. It does the same for Cowork projects and their threads: view, pin, mark as unread, rename, resolve, export and delete threads, and create, rename, archive and delete Cowork projects. And it manages your artifacts (docs, sheets, slides, whiteboards, designs and pages): browse them by type, project or who shared them, sort them into folders and Cowork projects, pin, rename, duplicate and delete them, and make new ones.

It runs inside the claude.ai page and uses the session you're already signed in with. No password or session key is copied anywhere, and nothing is sent anywhere except claude.ai itself. The picture in an artifact's preview loads from claudeusercontent.com, where claude.ai keeps it. Exports and backups download straight to your computer.

> **Unofficial.** It calls claude.ai's internal web API, the same calls the claude.ai web app makes. Anthropic doesn't document or support that API, it can change without notice, and automated use of claude.ai may conflict with its terms of service. Use it on your own account, at your own risk. When a call fails, the organizer stops and shows the error rather than guessing. Not affiliated with or endorsed by Anthropic.

## Install

1. Install a userscript manager in your browser: [Tampermonkey](https://www.tampermonkey.net/) or [Violentmonkey](https://violentmonkey.github.io/). In Chrome, Tampermonkey also needs **Allow User Scripts** turned on in its extension details ([Tampermonkey FAQ](https://www.tampermonkey.net/faq.php?q=Q209)).
2. In the manager's dashboard, create a new script, replace its contents with [`claude-chat-tidy.user.js`](claude-chat-tidy.user.js), and save.
3. Reload claude.ai. An **Organize chats** button appears in the bottom-right corner.

To update, paste the new version of the file over the old one.

It's written for Chrome. Firefox hasn't been tried: userscripts there make requests differently, and claude.ai may refuse them.

## Use

Open the organizer with the **Organize chats** button, **Alt+Shift+O**, or the userscript manager's menu. The two tabs at the top switch between **Chats** and **Artifacts**. If you have more than one account (for example personal and team), switch between them at the top right.

### Move things

Every chat's row shows the project it's in, and every artifact's the folder. Click that (or **Move to…** where it's in none) to move it. For several at once, tick them and press **Move to…** above the list, or press **M**. Next to the folder, an artifact's row shows its project, with a menu of its own: see [Put artifacts in projects](#put-artifacts-in-projects).

- The picker lists your projects, the sections of claude.ai's sidebar, or your artifact folders. Type to find one. A click, or **Enter** on the highlighted one, moves right away.
- Type a name that doesn't exist yet to make a new project (private), section or folder with it.
- **No project**, **No section** and **No folder** at the top take things out again. So do **Remove from project**, **Remove from section** and **Remove from folder** in the right-click menu.
- Moving chats into a shared project asks first, because others may be able to see them there.
- As in claude.ai, a chat is in one section or pinned, not both. Moving a pinned chat into a section unpins it, and pinning a chat takes it out of its section.

You can also drag: a chat onto a project, a section or **No project** in the sidebar, or an artifact onto a folder. Dragging a ticked row moves everything that's ticked; dragging any other row moves just that one. Archived projects don't take drops. Dropped outside the organizer, for example into a notes app, chats arrive as links.

### Put artifacts in projects

If your account has Cowork projects, click the project on an artifact's row (or **Add to…** where there's none) to add it to one or take it out. For several at once, tick them and press **Add to project…** above the list. A row's right-click menu has both too.

- An artifact can be in several Cowork projects, so adding it to one doesn't take it out of another. To take it out, pick the project under **Take out of**.
- Type a name that doesn't exist yet to make a new, private Cowork project with it.
- As when you add one in claude.ai, the project gets a link to the artifact among its files, and its Claude gets access to the artifact: to edit it, where claude.ai offers that, or else to read it. Taking the artifact out removes both.
- Adding to a Cowork project that's shared asks first, because others may be able to see the artifact there.
- What was made in one of a Cowork project's threads belongs to that project and can't be taken out.
- Other projects can't hold artifacts. One shows there only because a chat in the project was started with it, so there's nothing to add or take out.

### Go through them one by one

**Go through one by one** above the list shows each chat in turn, with its first messages beside your fullest projects and sections, numbered **1** to **9**.

- A number files the chat there and shows the next one. The numbers stay the same throughout.
- **0** marks a chat to archive. Nothing is archived yet: the marked ones are ticked at the end, and you archive them together.
- **→** leaves a chat as it is, and **←** goes back. **↑** and **↓** scroll its messages.
- Typing finds any other place, or makes a new one.
- **Ctrl+Z** (**Cmd+Z** on a Mac) takes back your last decision and shows that chat again.
- **Esc** finishes. **Continue one by one** picks up where you stopped, until you reload the page.

To go through only some, tick them and press **One by one**. Artifacts go to folders the same way, without the **0**.

### While changes run

Moving, adding to projects, pinning, renaming, marking, resolving, archiving and deleting run in a line under the list, one after the other. You can go on working, and start the next change before the last is done. When a change is over, the line says how it went, and **Undo** (or **Ctrl+Z**) puts things back where they were. Press it again to undo the change before that.

There's no undo for archiving, deleting, importing, converting, duplicating, or making something new. Undoing a move into a new project leaves the new project there, and so does undoing what added artifacts to a new Cowork project.

You can close the organizer while changes are under way. The **Organize chats** button then shows how many are left, or that something went wrong. Keep the claude.ai page itself open until they're done: leaving it drops the ones that are still waiting, so the browser asks first.

If something fails, the line says which ones and why. **Try again** repeats it for those, and **Select them** ticks them, to do something else with them. What a change is still on the way for can't be ticked, so **Select all** leaves it out.

### Find, group and select

- **Find:** search titles (press **/**), show only what you haven't used in 30 days, 90 days, 6 months or a year, and sort by last used, least recently used, newest or title.
- **Sidebar:** each place shows how many chats or artifacts it has. A dot in the list marks unread chats and threads, and a star pinned ones. Two people next to a name mean that it's shared.
- **Group:** the last menu above the list puts it under headings. Click a heading to close or open its group, or use **Close all groups**.
  - **Chats:** by project, last used, date created, or section.
  - **Threads:** by last used, date created, status, or who started them.
  - **Artifacts:** by project, last used, date created, type, folder, who shared them, or who can open them.

  The two by time go by day at first (today, yesterday, the previous 7 and 30 days) and then by month. The sort order applies inside each group. **Select all** leaves out what's in closed groups. Chats, threads and artifacts each keep their own grouping in this browser; which groups are closed is forgotten when the page is reloaded.
- **Hide shared:** leaves out whatever other people can open: shared projects, Cowork projects with other members, shared folders, artifacts others can open, and artifacts others shared with you. They go from the sidebar and its counts, from the lists, and from the places you can move, add or import things to. Your own chats in a shared project stay under All chats. The setting is kept in this browser until you untick it.
- **Preview:** click a row to read a chat's first messages without leaving the organizer, and to see its project, section and dates. **Open** shows it in a new tab.
- **Select:** tick rows, **Shift**-click a second box to select the range between them, or **Ctrl**/**Cmd**-click a row. The box on a group's heading selects the group, and **Select all** everything in the list. **Back to …** brings back the selection you had before one of those two. The counter tells you when some selected chats are hidden by the search or a filter.

### What else you can do with chats

With chats ticked, these are above the list or under **More**. Right-click a row, or press its **⋯**, for the same actions. On a ticked row they apply to everything that's ticked, on any other row to just that one.

- **Archive:** the chats leave your chat list but aren't deleted. The organizer doesn't list archived chats. To bring one back, open **Your library** in claude.ai and change **Active** to **Archived**.
- **Delete:** lists every chat it will delete before you confirm, and downloads a backup first unless you untick it.
- **Pin** or **Unpin:** the button says **Unpin** when everything ticked is pinned; otherwise it pins the ones that aren't.
- **Rename:** one at a time.
- **Export:** a .zip of Markdown (easy to read), JSON (everything claude.ai returns), or both.
- **Mark as unread**, or **Mark as read** when all of them are unread. It works on chats Claude has replied in.
- **Import into Cowork project** (shown when your account has Cowork projects): turns each chat into a thread in a Cowork project. You can also drop chats onto one in the sidebar. claude.ai archives the original chat right away, so it leaves your chat list, and deletes it after the number of days it states (14 when this was written). There's no undo: claude.ai has no way to turn a thread back into a chat. The organizer first asks claude.ai about each chat and imports only chats claude.ai would import without warning about anything. The confirmation lists the rest with claude.ai's reason, for example chats in a project (take them out of the project first), chats already imported, and chats whose files wouldn't come along. Import those from the chat in claude.ai, which explains what changes. A backup downloads first unless you untick it.

### Projects

**New** next to **Projects** makes one. The other actions are in the **⋯** menu next to a project in the sidebar, on a right-click, and under **Project actions** above the list while it's open.

- **Convert to Cowork project:** runs claude.ai's own conversion. claude.ai makes a new Cowork project, copies over the project's instructions, knowledge files and memory, attaches its chats, and archives the original project. The chats aren't moved or deleted: they stay in your chat list, under the archived project, whose menu then links to its Cowork project. To undo, restore the archived project from its page in claude.ai; the Cowork project stays until you delete it there. The organizer first does a dry run of the conversion and converts only projects claude.ai would convert without warning about anything. It names what claude.ai would warn about, for example locked or overlong instructions, files too large to copy, or scheduled tasks that would be paused, and leaves those projects to claude.ai's own convert button, which explains what changes. claude.ai converts only private projects, so the action is off for shared ones, and it isn't offered for archived projects.
- **Delete project:** claude.ai deletes a project together with its chats, instructions and knowledge files, so you choose what happens to its chats. **Keep them** (the default) moves them to No project first. **Delete them with the project** downloads a backup first unless you untick it. The action is off for projects someone else owns. **Open in claude.ai** takes you to the project page, where you can download knowledge files first.

### Cowork projects and their threads

If your account has Cowork projects, they're at the end of the sidebar. The number next to each is how many threads it has, resolved and archived ones included. The numbers fill in shortly after the organizer opens, because each Cowork project has to be read for its count; one that can't be read stays blank. If the Cowork list can't be loaded (it comes from a separate, beta part of claude.ai's API), the sidebar says so and everything else works as before.

- **Threads:** open a Cowork project to see its threads, each with its status if it needs input, failed, is still working, or was resolved or archived. Searching, sorting, previewing, selecting, **Rename**, **Pin**, **Mark as unread**, **Export** and **Delete** work as they do on chats. Pinned threads are at the top of the Cowork project in claude.ai. **Resolve** marks threads as done, and **Reopen** undoes that. Claude finishes any reply it's working on in a thread you resolve. Exports and backups hold a thread's messages and the names of attached files, not the files themselves. Threads can't be moved to another Cowork project (see [below](#what-it-doesnt-do-yet)).
- **Manage them:** **New** next to **Cowork projects** makes a private one (shown when the account already has at least one). The **⋯** menu has **Rename**, **Archive**, **Restore** and **Delete**. Archiving keeps its threads. Deleting removes everything in it: its threads, its own chat with Claude, its files, instructions and memory. The backup covers only the threads' messages. These are off for Cowork projects someone else owns.

### Artifacts

The **Artifacts** tab lists your artifacts and the ones others shared with you, with entries in its sidebar for the pinned ones, the ones **Shared with you**, your folders, and each type there is, such as Docs, Sheets, Slides or Whiteboard. **Pages** are the ones without a type. If the artifacts can't be loaded, yours or the ones others shared, the sidebar says so and everything else works as before.

- **Each row** shows the artifact's type, folder and project, and who can open it: anyone with the link, your organization, or specific people. For the ones others shared with you it names the person, if claude.ai says who it is. You can search, preview and open those, but not select or change them.
- **The preview** shows claude.ai's picture and description of the artifact; **Open** shows the artifact itself.
- **Its project** is a Cowork project that has it among its files or made it in one of its threads, or a project with a chat that was started with it. claude.ai's lists don't say which chat an artifact was made in, so one Claude made partway through a chat in a project shows no project. The names of Cowork projects fill in shortly after the organizer opens, like the thread counts. If a Cowork project can't be read, the sidebar says so. To change it, see [Put artifacts in projects](#put-artifacts-in-projects). Grouped by project, an artifact in several projects is listed under each of them, but it's one artifact: ticking it in one place ticks it everywhere, and it counts once. Grouped by who shared them, the ones you shared are under **You**.
- **Rename** (one at a time), **Pin** and **Unpin** work as they do on chats.
- **Duplicate:** makes a private copy of each, named by claude.ai, outside any folder.
- **Delete:** if claude.ai's Trash is on for your account, they go there and the confirmation says for how long. If it's off, they're deleted for good, and the confirmation says that. The organizer can't back artifacts up, so save a copy from claude.ai first if you want one.
- **Make one:** **New** next to **Artifacts** offers the types in claude.ai's own New menu and makes an empty, private one.
- **Folders:** if your account has them, they're in the sidebar, a folder inside another as **House / Kitchen**. **New** makes one, and the **⋯** menu renames or deletes it. Deleting a folder never deletes what's in it: that moves to the folder around it, or out of all folders. Shared folders are listed, but you can't move artifacts into them or delete them from here, because that changes who can open what; claude.ai explains that and asks first.

### Keys

| Key | What it does |
|---|---|
| **↑** **↓** | Go to the row above or below |
| **Space** | Tick the row (with **Shift**, the range up to it) |
| **Enter** | Preview it |
| **M** | Move what's ticked, or else the row |
| **/** | Search |
| **Ctrl+Z**, **Cmd+Z** | Undo the last change |
| **Esc** | Close the menu, dialog, picker or preview that's open, then the organizer |

## Safety

- Changes run one request at a time with short pauses. If claude.ai asks to slow down (429), the organizer waits and retries.
- **Stop** ends a change after the current step. Nothing after that point is changed, and what's left is ticked again.
- A row doesn't show its new place until claude.ai has accepted the move. Until then it's dimmed and says where it's going.
- A run stops at once if claude.ai answers that you're signed out (401/403), and after 3 failures in a row.
- Sections and pinned threads are part of the settings claude.ai syncs for its sidebar, so the organizer changes only those parts and leaves the rest as it was. If the settings changed since it read them, for example in another tab, claude.ai refuses the change and the organizer makes it again on the new ones. If saving fails, nothing moves. A claude.ai page that's already open may need a reload to show the change.
- After a move, archive or delete, once nothing has changed for a moment, the organizer reads the chat list again. It reports any chat that didn't end up where it was sent, and any archived or deleted chat that's still listed.
- Adding an artifact to a Cowork project, or taking it out, takes two steps: the link among the project's files, and the access for its Claude. If the second fails, the organizer takes the first back, and says so if it can't. It deletes only a file that is exactly the link claude.ai writes for that artifact, and leaves alone any access the project's Claude has because it made the artifact.
- **Undo** takes back only what's still as the change left it. It leaves alone, and says so, what was moved or renamed since, and what came from a place that's archived or gone. An undo that fails stays the next one in line, so pressing it again never reaches past it to an older change.
- Going through chats one by one never archives or deletes anything. What you mark is only ticked at the end.
- With **backup first** on, a chat whose backup fails is not deleted.
- Moving chats into a shared project needs an extra confirmation, because people in that project may be able to see them, and so does adding artifacts to a shared Cowork project. Every other move happens at once.
- An import into a Cowork project is never started by a drop or a click alone. claude.ai checks every chat first, and the confirmation lists what will be imported and what won't, says when claude.ai deletes the originals, and warns when the Cowork project has other members. With **backup first** on, a chat whose backup fails is not imported. Afterwards the organizer reads the chat list again and reports any imported chat that's still in it.
- Deleting artifacts first asks claude.ai whether its Trash is on. If it doesn't answer, nothing is deleted, and if it refuses to move an artifact to Trash, the artifact is left alone, not deleted for good. The confirmation warns when some of them are shared. Afterwards the organizer reads the artifact list again and reports any that's still there.
- A project is converted only after claude.ai's dry run raises nothing and you confirm. The organizer then follows the conversion until claude.ai says it has finished, paused or failed, and says which. If it's still running after 5 minutes, or you press **Stop**, the organizer stops waiting and points you to claude.ai; the conversion itself carries on there.
- A project is deleted only after a fresh read of your chat list shows that every chat still in it is one you agreed to delete (and, with backup on, one in the backup). So a chat that was added from another tab, or that failed to move out, stops the delete instead of being lost with the project.
- Deleting a shared project warns that it disappears for everyone, along with any chats other people started in it. The organizer can't see or keep those chats.
- With **backup first** on, a thread whose backup fails is not deleted. Deleting threads or a whole Cowork project that has other members warns that they disappear for everyone.
- A Cowork project is deleted only after a fresh read shows that none of its threads is new or changed since you confirmed. If any thread can't be backed up, nothing is deleted.

## First run on your account

The calls for listing chats and projects, creating a project, moving chats into a project, pinning a chat and deleting a chat were tried against claude.ai before this was written. Renaming and removing a chat from a project follow calls recorded by another open-source tool. Deleting a project follows the call other projects that reimplement claude.ai's server handle. None of those three has been tried here yet. Listing Cowork projects and the import check were tried against claude.ai. The import itself follows the request claude.ai's own import sends, but the organizer hasn't sent it to claude.ai yet. Converting a project follows the dry run and conversion requests claude.ai's own convert button sends, recorded from claude.ai, but the organizer hasn't sent them yet either. Creating, renaming, archiving, restoring and deleting an empty Cowork project, deleting one with threads, and listing, previewing, renaming, exporting and deleting threads were tried against claude.ai, on private Cowork projects. Shared ones haven't been tried yet. The requests for resolving and reopening a thread, marking chats and threads as unread, archiving a chat, pinning a thread and moving chats into sections were each tried against claude.ai, but not yet from the organizer itself. For artifacts, listing, previewing, pinning, moving to a folder and out again, and renaming a folder were tried from the organizer against claude.ai. Making, renaming and duplicating an artifact and making a folder were tried with the same requests, but not from the organizer itself. The projects shown on artifacts are read from answers recorded from claude.ai (a Cowork project's file list, its thread list and the chat list), but the organizer hasn't read a file list from claude.ai itself yet. Adding artifacts to Cowork projects and taking them out follows claude.ai's own code, and the text of the link a file recorded from claude.ai, but neither has been tried yet. Listing the artifacts others shared with you follows claude.ai's own code and hasn't been tried yet either, and neither has reading the names of people who started threads, which follows a request recorded from claude.ai. Deleting artifacts, for good or to Trash, and deleting folders follow the requests in claude.ai's own code and haven't been tried yet, and neither has anything with shared folders. **Undo** sends the same requests as the changes it takes back, but hasn't been tried against claude.ai yet. If claude.ai counts a move as using a chat, the chat's last-used date changes, and undoing the move doesn't bring the old one back. Go through these once, in order:

1. Open the organizer. The chat count and project counts should match claude.ai.
2. Preview a chat, then export it, and open the downloaded Markdown file.
3. Create a test project from the sidebar (**New**). Move one chat into it and check in claude.ai that it's there. Then press **Undo** and check again.
4. Rename a chat and check the new name in claude.ai.
5. Start a throwaway chat in claude.ai, reload the organizer, and delete it with backup on.
6. Delete the test project from step 3, now empty, and check in claude.ai that it's gone.
7. Make another test project with one throwaway chat in it, and delete the project with **Keep them**. The chat should end up under No project.
8. If you use Cowork: start a throwaway chat in claude.ai, reload the organizer, and import it into a Cowork project. Check in claude.ai that it's a thread there and that it's gone from your chat list.
9. If you use Cowork: make a private test project with one throwaway chat, reload the organizer, and convert it. Check in claude.ai that the Cowork project exists and that the test project is archived, and in the organizer that the project's menu links to its Cowork project.
10. If you use Cowork: make a test Cowork project with **New** and start two throwaway threads in it in claude.ai. Open it in the organizer, preview and export a thread, and check the messages in the download. Rename one thread and delete the other, and check both in claude.ai. Then delete the test Cowork project.
11. Move a throwaway chat into a new section, reload claude.ai and check its sidebar, then press **Undo** and check again. Mark the chat as unread and archive it, and check that claude.ai lists it under **Your library** with **Archived** chosen.
12. Make a doc with **New** next to **Artifacts**, and duplicate it. Move both into a new folder, and check in claude.ai's artifact library that they're there. Delete the folder and check that both are still listed, then delete both.
13. If you use Cowork: open a Cowork project in claude.ai that has an artifact among its files, and check that the organizer shows the project's name on that artifact. Then add a throwaway artifact to a private test Cowork project, and check in claude.ai that it's among the project's files and opens from there. Press **Undo** and check that it's gone from the files.
14. Move three throwaway chats to different projects with **Go through one by one**, undo one of them on the way, and check in claude.ai that the other two are where you put them.
15. If others shared artifacts with you: open **Shared with you**, group by who shared them, and compare with **Shared with you** in claude.ai's artifact library.

## What it doesn't do (yet)

Listing or restoring archived chats, renaming, reordering or deleting sections, and pinning or renaming projects aren't included. If claude.ai has never saved any sidebar settings for your account, the picker offers no sections until you make one in claude.ai.

For artifacts, the organizer doesn't change who can open them (except for a Cowork project's Claude, when you [add one](#put-artifacts-in-projects)), export what's in them, list or restore what's in Trash, move folders or make one inside another, or change, pin or duplicate artifacts other people shared with you. What's in an artifact can't be exported because it's on a separate site that the claude.ai page can't read. Artifacts that exist only inside a chat aren't listed; they're deleted with the chat.

Other actions need one more internal call each. To capture one in Chrome or Edge: open DevTools on claude.ai, go to the Network tab and tick **Preserve log**, do the action once by hand, then use the download arrow and pick **Export HAR (sanitized)**. That version leaves out your cookies and sign-in headers, which "Copy as cURL" includes. The file still holds your name, email, organization ID and chat titles, so share it only with someone you trust and delete it afterwards.

Threads can't be moved between Cowork projects, because claude.ai hasn't released a way to do it: its web app has the action behind a switch that was off for the accounts this was checked with. The organizer also doesn't start, answer or archive threads, or set reminders on them, or change a Cowork project's members, instructions or files (other than links to artifacts).

The organizer converts projects one at a time. It doesn't use claude.ai's convert-everything option. It lists up to 200 Cowork projects, as many as claude.ai's own list asks for. It can't turn a thread back into a chat, because claude.ai has no way to.

## Development

Prerequisites: [mise](https://mise.jdx.dev/).

```sh
mise install                                  # Node and pnpm, as pinned in mise.toml
pnpm install
pnpm exec playwright install chromium         # browser for the tests
pnpm test                                     # browser tests against a mock claude.ai
pnpm dev                                      # mock claude.ai at http://127.0.0.1:8790 (set PORT to change)
pnpm build                                    # join src/ into claude-chat-tidy.user.js
```

The code is in `src/`, and `pnpm build` joins it into the one file people install, comments included and not minified. Don't edit that file by hand: the next build overwrites it. The tests and `pnpm dev` build from `src/` as they go, so they don't need `pnpm build` first. For a new version, change `@version` in `src/header.txt`, run `pnpm build`, and commit the built file on its own.

`pnpm dev` serves a stand-in for claude.ai with sample chats, so you can try the organizer without touching a real account. The tests start their own copy of it, drive the organizer in headless Chromium, and check the exact API calls it makes.

| File | What it is |
|---|---|
| `claude-chat-tidy.user.js` | The userscript, the only file you install, built from `src/` |
| `src/` | The source, one file per area; each says at the top what it holds. `state.js` has what's loaded and shown, `api.js` the claude.ai calls, and `main.js` is where it starts |
| `build.mjs` | Joins `src/` into the userscript |
| `tests/mock-server.mjs` | The mock claude.ai: fixture data, the endpoints the script calls, failure and delay injection |
| `tests/organizer.spec.mjs` | Browser tests |
