# Work in Panther

Sign in with TitleCat to open your team workspace. You can read customer records, shared mail
and team requests before connecting an AI agent. Return to **Settings → Accounts** whenever
you want to change a connection or reopen setup.

## Set up the work you do

- **For everyday work**, keep the default folder. Threads in **General** get their own folders.
  Connect Google for your mailbox and agenda. On Mac, **Connect Slack** opens your workspace
  and app approval in the same window. Close it once approved. If your company requires an
  external browser, use **Use browser**. You might still need to sign in on this device.
- **For code**, choose a project if your agent needs that checkout and its instructions. Pick
  an existing project, open a folder on desktop or clone TitleCat where available. To return to
  General, choose **Use default folder**. Your checkout stays where it is. Some computers require
  you to choose a project.
- **For agent help**, connect an agent. On the desktop, keep **Let agents on this computer use
  TitleCat** checked at sign-in to connect company tools and Kit. Agents can take actions through
  your connected services. This enables the MCP gateway for HTTP tools. Other tools may ask
  you to sign in again.

Already signed in? Open **Settings → Accounts** and find **TitleCat tools for agents**. You can
enable, check or disconnect access here. Start a new thread or restart the agent in an existing
thread to pick up newly enabled tools.

Signing out also revokes tool access linked to that login. Browser and remote connections use
a separate sign-in. If you’re switching people on a shared device, check **Settings → Tools**
and the separate desktop windows for Google, Slack and TitleCat.

Keep Slack connected and signed in on this computer to receive huddle invitations while you
work elsewhere in Panther. **Open Slack** lets you respond. To see the alert when another
app has focus, allow Panther notifications in your system settings.

To share from a huddle on Mac or Windows, choose **Allow Once**, then pick a window or screen.
If the macOS picker doesn’t open, try sharing again and check **Use Panther’s list until restart**.
That option needs Screen Recording access for Panther in macOS **Privacy & Security**.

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
choose **Search TitleCat**. Paste a TitleCat link or enter `commitment:8421` to open a record.
Use **Choose fields** when your agent only needs part of it.

Open a company in **CRM** to see its people, conversations, issues, investigations and files.
Select a contact’s email address to write from your own mailbox. **All CRM mail** is read-only.
Reading a teammate’s CRM-labelled mail leaves their Gmail read state alone.

For a Support reply, claim the case and review the conversation. **Draft with my agent**
prepares a prompt with the conversation. Panther opens a separate draft when an existing chat
or another attachment could mix customers. Send the prompt when you’re ready. Once the agent
finishes, use **Review agent reply** and **Insert into reply** to edit the suggestion. Check
the sender and recipients before sending. You can resume a saved reply from the conversation.
Review the whole conversation before sending. If a correction arrives, Panther asks you to
review it again. A new owner writes their own reply. Your unsent draft stays private.
If delivery is uncertain, check the attempt before sending again.

Use **Add to thread** to put an item in the open draft. Hold **Shift** as you click to start
a separate thread with that item. Both actions leave it unsent. After you send, teammates
with access to the item can follow your avatar there to read your team conversation.
Two people who received the same email can see the link in their own inboxes.

To attach just one Gmail file, use **Add to thread** beside the file or in its preview.
Shift-click starts a separate draft. Check the filename before sending. The agent will
receive that file without the rest of the conversation.

Panther also recognizes exact ticket numbers, CRM links, email links and Slack permalinks in
your messages. Linking a Slack reply also links its parent thread. A badge in a private channel
or direct message requires access to the message. When your desktop agent reads individual
items through TitleCat, Panther can link them after it answers. A search result or matching
subject alone won’t create a link. Use the link count in the thread header to review or unlink
items. Unlinking leaves the team conversation visible.

On desktop, Slack keeps your place as you switch projects. A dot on the Slack tab signals
unread activity. Incoming huddle invitations can still reach you on other pages.

To move between open tabs, press **⌘⇧←** or **⌘⇧→** on Mac, or **Ctrl+Shift+Left/Right**
elsewhere. Text selection takes priority while editing. For a page shortcut like **G then M**
for Mail, leave the editor first, press G, release it and press M. Check **Settings → Keybindings**
to change either shortcut.

## Bring a meeting into a thread

In Panther desktop, open **Granola** and connect a personal key with **Personal notes**
access from **Granola → Connect → Personal API keys**. Panther encrypts it on this device
for your TitleCat sign-in. Disconnecting removes the local key. To revoke it everywhere,
use Granola.

Browse notes or search transcripts. Granola lists meetings once a summary is ready.
From **Home → Today**, use **Find notes** after a meeting to narrow the list to that date.
Check the meeting title and time before attaching it.

Choose **Add full transcript** for the whole conversation, including passages outside a
search result. **Link only** includes the title, date and a link that reopens the meeting in
Panther. You can also add a summary or select individual passages. Private notes stay separate.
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

Choose **Copy team link** from the visibility menu or the conversation in Team sessions.
The recipient can open it in Panther with their TitleCat account. **Working…** below the
latest message means the owner’s agent is still running. **Connection lost** means Panther
has stopped receiving updates. An interrupted turn is marked separately.

When the original computer is offline, Panther shows the saved conversation and any synced
visuals. Open the updated Panther on that computer to restore access to the original thread.
Choose **Retry** to reconnect immediately. Self-contained HTML works inside the reader. External
resources stay blocked. A result that no longer exists on the original computer may stay
unavailable.

Choose **Private** in the thread header or send `/private` on its own to hide the whole
conversation and its linked checkpoints. You can do this before your first message. Choose
**Public** or send `/public` on its own to share the conversation again, including earlier
messages. These commands stay in Panther. Writing `[private]` in a message has no effect on
team visibility.

If an earlier version marked a thread **Private**, choose **Public** to share it. Likewise,
you can share an older local thread marked **Only here**. Panther checks previously shared
threads for missing replies when you sign in on the original computer. **Sync failed** means
Panther will retry. **Hiding…** means earlier messages may still be visible until TitleCat
confirms the change. Reconnect if needed.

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
can interrupt work. Use **Continue** on a stopped turn when available. If a resumed task
finished early, **Draft follow-up** prepares a message you can review before sending.
Check whether an external action has already completed before asking the agent to repeat it.

## Work with a browser or terminal

The address bar uses Google for searches by default. Choose a different provider in Settings.

Paste an absolute path or a **file://** address for a project HTML file into the browser address
bar. The file opens in File Preview. Choose **Open in browser** to let an agent with browser
access inspect it in this thread. In a streamed tab, choose **Release control** to let the agent
interact. Browser tabs and files stay with their thread. If a link expires, open the file again.

On Mac, right-click an editable field on a secure page and choose **Open 1Password**.
Verify the site in the menu before filling. For orders and commitments that need the TitleCat
extension, choose **Open in Chrome** and use your existing Chrome profile.

Open the terminal with **⌘J** on Mac or **Ctrl+J** elsewhere. For Git and project controls,
open **Thread details** in the header or press **⌘⇧B** on Mac or **Ctrl+Shift+B** elsewhere.
The panel starts closed. To give a command a button, choose **Add project script**.
Give it a name and a command. Leave automatic runs off for commands such as a push.
Choose **Save action**, then use the script button or its menu to run it in the thread’s folder.
