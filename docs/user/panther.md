# Work in Panther

Sign in with your TitleCat work account to open Panther. If you followed a link, Panther
returns you to that page after sign-in. If your session expires, sign in again to continue.

On a new Mac, connect an AI agent and choose **Open Panther** when setup is ready.
**Optional setup** offers Panther for Chrome and a project checkout for code work.
Use **Settings → Accounts** to manage connections or reopen setup.

## Set up the work you do

- **For everyday work**, keep the default folder. Threads in **General** get their own folders.
  Connect Google for mail and your agenda, and Slack for messages. Approve access in your
  usual browser. Calendar, Meet and Slack also need a web login on this computer. Import
  existing browser sessions or sign in on the device if prompted.
- **For code**, choose a project if your agent needs that checkout and its instructions. Pick
  an existing project or open a folder on desktop. To clone TitleCat during setup, use Panther
  Desktop with a GitHub account that has read access to the repository. To return to General,
  choose **Use default folder**. Your checkout stays where it is.
- **For agent help**, signing in on your Mac automatically connects local agents to
  TitleCat and Kit when your computer allows it. Agents can act through your connected
  accounts. Other tools may ask you to sign in again.

To stop local agents using TitleCat, open **Settings → Accounts → TitleCat tools for agents**
and choose **Disconnect**. Access stays off until you reconnect it or sign in to Panther again.
Start a new thread or restart the agent in an existing thread to pick up newly enabled tools.

Signing out also revokes tool access linked to that login. Browser and remote connections use
a separate sign-in. Before handing over a shared Mac, check **Settings → Tools** and
sign out of Google and Slack in **Settings → Accounts**. Their device logins can outlast
your TitleCat session.

On Mac, choose **Set up 1Password** during setup or in **Settings → Accounts**. Open
**Persistent browser** to use saved logins and passkeys. If Webshare can’t restore a proxy,
browsing pauses. Choose **Retry Webshare** to reconnect. Choose **Use system connection
for this session** only if you want to browse without that proxy.

Keep Slack connected and signed in on this computer to receive huddle invitations while you
work elsewhere in Panther. **Open Slack** lets you respond. To see the alert when another
app has focus, allow Panther notifications in your system settings.

To share from a huddle, choose **Allow Once**, then pick a window or screen. On Mac, follow
any system prompts for screen recording. You can review that permission in **System Settings →
Privacy & Security**. Open the huddle in its own window to switch between **Full**, **Floating**
and **Bar**. Sharing starts in the full window. Leave macOS full screen before switching to a
compact layout. Slack’s controls still handle muting and stopping the share.

For [dictation](voice-input.md), open **Voice settings** during setup or use **Settings → Voice**.
Choose Apple Speech on a supported Mac or select your own computer and download a local
model such as Parakeet for English. Both options work without a personal API key.
Use **Test microphone** before your first recording.

## Start with the customer

Open **Home → Needs you** to review questions, handovers, drafts and Support cases. Check
**Running** for work already underway and **Automations** to see where Kit needs help. Check
**Waiting** for follow-ups. A new customer reply can bring a case back for review.

Use **Find** in the sidebar for a TitleCat search. You can also press **⌘K** on Mac or
**Ctrl+K** elsewhere. Try `customers: Harborlight`, `issues: invoice`,
`support: missing exhibit` or `archive: county index`. A regular search stays local until you
choose **Search TitleCat**.

Use **Find → Team sessions** or type `sessions: survey` to search shared conversations
and checkpoint notes together. A record number or the literal text `[private]` in that
search stays within Team sessions. **Session archive** searches the separate tool archives.

In **Find → Files and recordings**, enter a file number, address or ID. For a recording, try
`rec:123456`. You can also paste a TitleCat link or enter `commitment:8421` directly in Find.
Select a result to inspect related records without leaving your current page. Use **Choose
fields** to add just those details to your draft. Shift-click **Add to thread** for a new draft.

In Persistent browser, use **Add to thread** just before **Hide** on a TitleCat file row,
or beside the address bar on an open record. Nothing is sent until you send your draft.

Open a company in **CRM** to see its people, conversations, issues, investigations and files.
Select a contact’s email address to write from your own mailbox. **All CRM mail** is read-only.
Reading a teammate’s CRM-labelled mail leaves their Gmail read state alone.

Select a teammate’s mailbox to switch between **Inbox** and **Sent**. You can use
**Add to thread** directly on a row. On touch screens, open **More** for additional actions.

For a Support reply, claim the case and review the conversation. Check the sender and
recipients before sending. You can resume a saved reply from the conversation.
Review the whole conversation before sending. If a correction arrives, Panther asks you to
review it again. A new owner writes their own reply. Your unsent draft stays private.
If delivery is uncertain, check the attempt before sending again.

## Write and save mail

Start typing in **To**, **Cc** or **Bcc** to see matching recipients. Use the writing
toolbar to insert a link, inline photo or Google Drive link. Sharing a Drive link leaves
the file’s permissions unchanged. For a Gmail signature, choose the sending address, preview
its signature and insert it. **Manage signatures in Gmail** opens your Google settings.

In a new message, reply or saved draft, choose **Help me write**. Describe what you want to
say or how to revise the text. **Generate** sends your instructions and draft text to the
model shown in the editor. Review the suggestion, then choose **Apply**, try again or discard
it. You can undo an applied suggestion. You decide when to send the email.

If the model is unavailable, choose a supported text generator in **Settings → Threads →
Text generation** on your primary computer. A standard Codex CLI login alone can’t generate
inline suggestions. To use ChatGPT, open **Settings → Providers → Add provider → Codex**,
choose **Connect a ChatGPT account instead**, and select that account’s model for text generation.

Close a personal draft to keep it in Gmail. **Discard** removes it. If Gmail has a newer
version, choose which copy to keep. Save local edits as a separate draft if the original
was deleted or you need both versions. Wait for the save to finish before leaving Panther.

## Link work to a thread

Use **Add to thread** to put an item in the open draft. Hold **Shift** as you click to start
a separate thread with that item. Both actions leave it unsent. On send, the agent receives
the title and a reference it can open when it needs the details. Teammates
with access to the item can follow your avatar there to read your team conversation.
Two people who received the same email can see the link in their own inboxes.

To attach just one Gmail file, use **Add to thread** beside the file or in its preview.
Shift-click starts a separate draft. Check the filename before sending. The agent will
be able to open the selected file on its own.

Panther also recognizes exact ticket numbers, CRM links, email links and Slack permalinks in
your messages. Linking a Slack reply also links its parent thread. A badge in a private channel
or direct message requires access to the message. When your desktop agent reads individual
items through TitleCat, Panther can link them after it answers. A search result or matching
subject alone won’t create a link. Use the link count in the thread header to review or unlink
items. Unlinking leaves the team conversation visible.

In Calendar, open the event and choose **Add to thread**. In Slack, find the action in
the message toolbar. On desktop, Slack keeps your place as you switch projects. A dot on
the Slack tab signals unread activity. Incoming huddle invitations can reach you on other pages.

To move between open tabs, press **⌘⇧←** or **⌘⇧→** on Mac, or **Ctrl+Shift+Left/Right**
elsewhere. Text selection takes priority while editing. For a page shortcut like **G then M**
for Mail, leave the editor first, press G, release it and press M. Check **Settings → Keybindings**
to change either shortcut.

## Track production from a thread

Open **Thread details → Production status** to check the revision for a linked GitHub pull
request. To check a specific commit or pull request, choose **Track a revision** or
**Track a different revision** and paste its link. Panther saves that choice for the thread
on this device. Choose **Use linked pull request** to switch back.

The section shows checks for the exact revision and reports production separately for
each target. **Unconfirmed** means Panther has no production evidence for that revision
and target. Follow the links to inspect the commit or deployment.

## Bring a meeting into a thread

In Panther desktop, open **Granola** and connect a personal key with **Personal notes**
access from **Granola → Connect → Personal API keys**. Panther encrypts it on this device
for your TitleCat sign-in. Disconnecting removes the local key. To revoke it everywhere,
use Granola.

Browse notes or search transcripts. Granola lists meetings once a summary is ready.
From **Home → Today**, use **Find notes** after a meeting to narrow the list to that date.
Check the meeting title and time before attaching it.

Choose **Add to thread** from the list or an open meeting. Shift-click to start a new draft.
The link includes the title and date. Open it to return to that meeting. When you send it,
a local agent with TitleCat tools can read the summary or transcript for that turn. Private
notes stay separate. Keep Panther desktop open. To ask again after a restart or account
change, open the meeting and send a fresh link.

If your agent can’t open meeting links, **Add full transcript** lets you attach the whole
conversation, including passages outside a search result.

Open the attachment in the draft to check what will go to the agent. Large sources travel as
text files when you send. If a draft says **Reattach**, remove the expired chip and add the
source again. Panther saves encrypted draft items on this device for the current sign-in.
You may need to reattach after switching accounts, clearing local data or opening an older draft.
When CRM cannot verify the completeness of an older meeting import, **Add available transcript**
attaches only what CRM has. Open the original meeting in Granola for the complete transcript.

## Share a conversation

Open **Team sessions → Threads & checkpoints**. Expand **Your threads** to find your local
conversations, including settled and completed work. Choose **Team conversations** to read
what teammates are working on.

New threads you start while signed in are **Public** within TitleCat. When your Panther
is connected, teammates can read the original thread as it updates. They can expand **Worked
for…** to see tool calls, results and any reasoning summaries the agent shows. They can also
open images, files you sent and interactive HTML. Choose **Private** before sending anything
you don’t want to share with your team.

Teammates can’t send messages to your agent or approve its requests. Opening a linked record,
email or Slack message still requires access to the original. Content included in the thread,
including text a tool returns or a file you send, is visible to anyone on the team.

Choose **Copy team link** next to the visibility switch or in the conversation in Team sessions.
The recipient can open it in Panther with their TitleCat account. **Working…** below the
latest message means the owner’s agent is still running. **Connection lost** means Panther
has stopped receiving updates. An interrupted turn is marked separately.

Panther saves a read-only copy of each public thread so teammates can open the synced
timeline, tool details, files and visuals while the original computer is offline.
Open the updated Panther on that computer to fill gaps in older conversations. A file that
was removed before it synced may stay unavailable. Self-contained HTML works inside the
reader. External resources and access to the owner’s signed-in apps stay blocked.

Settle a thread to show a green **Done** badge on its linked items. Reopen it to clear
the badge. A thread in use shows **Working**.

Turn off the **Public** switch in the thread header or send `/private` on its own to hide
the conversation and its linked checkpoints. You can do this before your first message.
Turn it back on or send `/public` to share the whole history, including older local threads.
These commands stay in Panther. Writing `[private]` in a message has no effect on visibility.

The switch changes immediately. If TitleCat can’t confirm the change, earlier messages
may still be visible to teammates. Reconnect or click the cloud warning to retry. If you
turn sharing back on while offline, Panther confirms the withdrawal first. **Only here**
means Panther has no record of publishing the thread. Panther
also checks previously shared threads for missing replies when you sign in on the original
computer.

Open the original thread on its computer to let Panther find matching tool archive sessions.
Sharing again doesn’t restore withdrawn archive copies or checkpoints. Older sessions without
a matching identifier and copies other people already saved can remain.

## Pick up someone else’s work

Use **Continue in new thread** to review a short exchange and start your own unsent draft.
For a handover, share a checkpoint. Everyone at TitleCat can read the checkpoint and its
history, so leave private details out. Sharing a checkpoint
can also show live status. **New handover** lets you write a separate summary without linking a
thread. Questions to the owner are private between the two of you and disappear on transfer
or when sharing stops.

Reading a checkpoint or an archived transcript runs no model. **Accept only** transfers
responsibility. **Accept and open draft** also opens an unsent draft with the checkpoint and a
link. The sender’s prompt cache stays with them. Review the fresh-input estimate and check
outstanding actions before continuing. Acceptance does not stop a running agent.

**Team sessions → Tool archive** retains access to the existing redacted archive. **Continue in new
thread** starts with a short, editable exchange. You can substitute your own summary. Load
earlier messages at the top of the conversation.

## Update Panther

On Mac, check download progress in the Panther menu, sidebar or **Settings → About**.
If local threads are busy when the update is ready, wait for the restart prompt. Restarting
can interrupt work. Use **Continue** on a stopped turn when available.
Check whether an external action has already completed before asking the agent to repeat it.

## Work with a browser or terminal

Choose **Add to Chrome** during Panther Desktop onboarding or in **Settings → Accounts**.
Install [Panther for Chrome](https://chromewebstore.google.com/detail/panther-for-chrome/fagdgglfedokjbnelppbaeomoiohiedg)
in your Work profile, open its sidebar and sign in with TitleCat. Chrome installs updates automatically.

If you loaded Panther unpacked, check that your threads open in the Store copy, then remove the
unpacked copy in `chrome://extensions`.

The first time you open Panther in Chrome, allow work-site access to use **Add to thread**
and see linked sessions. You can also enable it later from the sidebar.

When you dictate in Chrome, Panther uses the transcription engine on the thread’s host.
Chrome asks for microphone access, and Panther shows where audio goes. A cloud provider
requires its own consent. To choose another destination, open **Settings → Voice**.

Use **+ → Workspace → Persistent browser** to keep a page open as you switch threads or
projects. Drag the divider toward the left edge to close the thread and give the workspace
the full window. Reopen the thread from the sidebar to return to the split.
Workspace tabs last for the current session on that computer. Choose **Browser**
in a chat for a tab that belongs to the thread. The address bar uses Google for searches by
default. Choose a different provider in Settings.

On Mac, choose **Set up 1Password** during setup or in
**Settings → Accounts → On this device**. Sign in with the extension to fill logins and
use saved passkeys. When setup finishes, Accounts shows **Ready in Persistent browser**.
Panther connects to 1Password and Granola automatically when their Mac apps are available.
Each app may ask you to approve the connection.

The **TitleCat** sidebar button returns to your last TitleCat tab in
**Persistent browser**. Use **+** inside the browser to open another site. With focus in
the browser, **⌘T** opens a tab and **⌘W** closes it. When a website offers a download,
choose where to save it in the Mac save dialog.

On first use, Panther checks for compatible extensions installed in Chrome and downloads
missing ones from the Chrome Web Store. Sign in separately in Panther. Your saved Chrome
and Panther Dev logins stay in their own profiles.

To use a proxy on Mac, open **Webshare** in the same toolbar, sign in and choose
**Connect** beside a proxy. Use **Disconnect** there to turn it off. This affects the
Persistent browser on this Mac. Thread browsers and other apps keep their own network settings.
If Panther can’t restore Webshare, browsing pauses. Choose **Retry Webshare** or use
the system connection for this session. You can retry individual extensions from **Browser settings**.
Agents can interact with the **Browser** in a thread. Your Persistent browser tabs stay
outside the agent’s browser tools.

Paste an absolute path or a **file://** address for a project HTML file into the thread browser
address bar. The file opens in File Preview. Choose **Open in browser** to let an agent with browser
access inspect it in this thread. In a streamed tab, choose **Release control** to let the agent
interact. If a link expires, open the file again.

On Mac, right-click an editable field on a secure page and choose **Enable accessibility for
Autofill** to let a password manager work with the field for one minute. Verify the destination
before filling. Try **Open 1Password** or open the site in your default browser if suggestions
don’t appear. For orders and commitments, use the TitleCat extension in Persistent browser.
You can also choose **Open in Chrome** from the record details to use your existing Chrome profile.

Open the terminal with **⌘J** on Mac or **Ctrl+J** elsewhere. For Git and project controls,
open **Thread details** in the header or press **⌘⇧B** on Mac or **Ctrl+Shift+B** elsewhere.
The panel starts closed. To give a command a button, choose **Add project script**.
Give it a name and a command. Leave automatic runs off for commands such as a push.
Choose **Save action**, then use the script button or its menu to run it in the thread’s folder.
