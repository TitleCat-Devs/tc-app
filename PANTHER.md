# Panther

Panther is TitleCat's fork of T3 Code. It adds a [company workspace](docs/user/panther.md)
on top of T3 Code and merges upstream every week
(`.github/workflows/panther-upstream-sync.yml`). Every Panther change should keep that merge cheap.

## Where Panther code lives

- `apps/web/src/panther/` owns the workspace UI and the adapters that attach work to a thread.
  Keep the corresponding `apps/web/src/routes/_chat.*.tsx` files thin. A page may also be a
  right-panel tab, where the workspace URL and the active thread URL are independent.
- `apps/desktop/src/panther/` owns embedded app profiles, Google Meet and the Granola bridge.
  A personal Granola key belongs to a verified employee on this device. Keep it out of the
  shared server, thread payloads and renderer storage.
- `packages/shared/src/forkBrand.ts`: every name, ID, scheme and path that differs from T3 Code.

## Rules for changes

- Put new code in a `panther` folder. Change an upstream file only to hook Panther in: an import
  and a call, a default, or a brand constant. Mark a hook whose reason isn't obvious with a
  `Panther:` comment.
- Don't restyle or extend shared components in `apps/web/src/components/ui`. Compose them in
  `panther/` instead, so upstream changes to them merge cleanly.
- Branding goes through `forkBrand.ts`. The packaging config's display strings are rewritten
  by `rebrandDisplayStrings`, so upstream's new "T3 Code" strings need no edit.
- Panther's own views are English-only; `apps/web/src/panther/**` is outside the
  translation lint, so upstream's translation catalogs stay untouched.
- Build on T3's own threads instead of adding server RPCs. Background threads tagged with any tag
  in `FORK_HIDDEN_THREAD_TAGS` stay hidden from thread lists on every client.
- Treat unsent company material as device-local. A persisted chip is only a reference. A missing
  reference must block sending rather than silently dropping the source or using another account.
  Keep archive privacy markers in both the payload and envelope while older collectors are in use.
  Those markers protect the source in the legacy archive. Only an explicit visibility choice in
  the header or a standalone `/private` or `/public` command changes team visibility.
  Use T3's linked-thread subscription and read-only timeline for the live team reader. Limit each
  read to the current publication, its original thread, and the items and attachments that thread
  actually contains. Never pass an environment credential or signed asset URL to a teammate. Redact
  credential fields in display text. Keep the saved conversation and generated results available
  when the host is offline. A team link identifies the publication and never grants access by itself.
- Verify the TitleCat employee before mounting the workspace or its native app views. Keep the
  sign-in callback outside that boundary. Desktop sign-in requests a distinct, revocable agent
  grant for the embedded primary server only. T3 owns the gateway credentials. Never copy a
  workspace token into a provider, server setting, URL or prompt. A remote machine needs its
  own authorization. The service checks each read and write, including access to linked issues.
  Visibility of a checkpoint, conversation or company alone grants no access to linked records.

## Panther UI

- Start with `apps/web/src/panther/ui`. Use `SearchField` for searches and `SegmentedControl`
  for one choice among peers. For new interactions, consult the installed UI SDK guide in
  `apps/web/node_modules/@ui-sdk/core/skills/ui-sdk/SKILL.md` and the matching component docs
  under `@ui-sdk/react/docs`. Give controls accessible names and let the primitive own focus
  and keyboard behavior. Keep agent access opt-in. Test actions with synthetic data.
- Lists, headers and open records fill the same pane. Use `PANTHER_PAGE_CONTENT` for the
  responsive gutters once per pane. Constrain sidebars and dialogs separately. Check the
  split pane as well as a wide window. A row with one link uses `LIST_ROW_LINK`. For a link
  plus Claim or another action, put `LIST_ROW_TARGET` and the button side by side in
  `ActionRow` so one element owns both edges of the hover and focus area.
- Put repeated actions like Claim, Add to thread and More in `IconAction`. Supply a
  descriptive accessible name and use a short tooltip when the name includes a subject.
  Let the button size the icon and spinner. Keep the primary action, such as Compose
  or Save, labeled. Reserve borders for controls that need a visible boundary.
- Wire the primary refresh through `PageRefreshButton` or `usePageRefresh` when the view has
  no visible button. Keep section-only actions on `RefreshButton`. Refresh the open object
  without losing unsaved edits, replaying writes, or reloading the application.

## Chrome side panel

Choose **Add to Chrome** during desktop onboarding or in **Settings → Accounts**.
Install [Panther for Chrome](https://chromewebstore.google.com/detail/panther-for-chrome/fagdgglfedokjbnelppbaeomoiohiedg)
in your Work profile, then open its side panel and sign in with TitleCat. Chrome installs updates automatically.
If you previously loaded Panther unpacked, check that your threads open in the Store copy, then remove the
unpacked copy in `chrome://extensions`.

For local development, run `vp run --filter @t3tools/web build:chrome-extension`
and load `apps/web/dist-chrome-extension` in Chrome 126 or newer.
Release the Store package independently of Panther Desktop. See the [Chrome release guide](docs/operations/panther-chrome-release.md).

With Panther Connect configured, sign in with the same TitleCat account in Panther Desktop
and in the Chrome sidebar. Desktop registers its environment during sign-in, and Chrome
discovers your linked environments and opens your existing TitleCat project when it is available.
Panther Connect automatically accepts connections between devices signed in to the same TitleCat account.
Chrome and Desktop use the same TitleCat workspace permissions. If Chrome is already signed in with
an older grant, choose **Enable workspace access** to approve the workspace permission once.
Sign out of TitleCat in the sidebar to disconnect Chrome from the account. See the
[relay setup](infra/relay/README.md) for deployment.

To pair directly, choose **Enter a local code**. On Panther Desktop, open
**Settings → Sharing & access → Authorized clients → Create link**, then copy the code.
For another machine, choose **Use a pairing link** and allow Chrome to reach the address.
Use **Settings → Environments** to add another instance after pairing.

The first time you open the side panel, choose **Allow site access** to get Panther controls
in Gmail, Slack, Calendar, Granola, and Sentry. TitleCat controls are included with the extension.
If you skip this step, choose
**Enable work sites** in the sidebar after connecting to Panther. Use Chrome’s context menu to
add a page or selection. **Add to thread** on a supported work site sends the item’s title and link.

If an existing Panther environment uses a separate TitleCat tunnel, choose
**Allow browser connection** to grant Chrome access to its address.

The badge beside **Add to thread** opens the linked conversation or lists all linked
conversations you can see. Your own conversation opens in the sidebar chat. A teammate’s
published session opens in Team Sessions inside the sidebar. Shift-click **Add to thread** starts a fresh
draft. Switching tabs restores the conversation you added each tab to. Panther saves the
item link when you send the message.

Chrome automatically connects its browser tools to paired Panther environments
while Chrome is running. Threads with agent browser access in those environments can
use ordinary tabs in this Chrome profile and open new tabs in the background.
You can switch threads, close the side panel, or start a thread from Panther
Desktop. Cancel Chrome’s debugging indicator to pause access until you reopen the
side panel. Remove the environment or revoke Chrome’s paired session to disconnect
it. For remote instances, use an HTTPS route or a local tunnel.

The company workspace has its own employee sign-in in Panther.

## Persistent browser extensions on macOS

Open **+ → Persistent browser** or select **TitleCat** in the sidebar. TitleCat resumes
its most recent tab. A record link opens that record. The puzzle icon on a thread browser
reopens the site locally, keeping login paths and dropping queries, fragments and record
paths. Keep these native tabs and extensions outside the preview service.

The Mac app loads approved 1Password, Webshare and Granola builds from
`work-browser-extensions/<id>-<version>/` under its own user data directory. It verifies
Chrome program files locally or retrieves the pinned release directly from the Chrome
Web Store. Keep cookies and extension storage separate. When changing a pin, verify both
the CRX and the unpacked files in [packages.ts](apps/desktop/src/panther/workBrowser/packages.ts).
Keep the existing partition names so upgrades retain the user's sign-ins. Meet shares the verified
Granola program files and helper identity, with separate browser storage and permissions.

The release script exports the pinned TitleCat extension Git tree from `~/tc/titlecat`
(override with `PANTHER_TITLECAT_REPO`). Update the tree and packaged digest together.
For Dev, copy `integrations/qualia-extension/` into the version directory under
`~/Library/Application Support/panther-dev/work-browser-extensions/`.

Use **Set up 1Password** during onboarding or under **Settings → Accounts**. The persistent
browser verifies the 1Password and Granola Mac helpers before starting their extensions.
Each app decides whether to trust Panther. Webshare's proxy belongs only to the
employee's native browser session. **Browser settings → Clear Persistent browser data**
clears that login's local browsing and extension data.

## Merging upstream

The sync workflow opens a pull request, or an issue listing the conflicts. To resolve locally:

```sh
git remote add upstream https://github.com/pingdotgg/t3code.git  # once
git fetch upstream && git merge upstream/main
```

Regenerate instead of hand-merging generated files: `vp i` for `pnpm-lock.yaml`,
`vp run i18n:generate` for translation catalogs; `routeTree.gen.ts` regenerates on the next web
build or dev run. To see every place Panther touches upstream code:

```sh
git diff upstream/main --stat -- . ':!**/panther/**' ':!apps/web/src/routes/_chat.*'
```

## Publishing Panther

Publish from the same commit on `main`. Choose a macOS release number and dispatch
**Panther release artifacts** on `main` with that number. The workflow tests the private Kit
listener on Linux, and installs and upgrades the x64 Windows package on Windows.
The stable Windows job uses [Panther's Windows signing profile](docs/operations/03_release.md#panther-windows-signing).
Use the preview channel while those credentials are being provisioned.

Download and extract the verified Windows artifact. On the Mac at that same revision, run
`node scripts/panther-release-mac.ts --release-version <version> --windows-artifacts <directory>`.
The publisher checks the Windows checksum and source revision before publishing alongside macOS. Signed Windows releases publish the updater manifest and the permanent installer.
If macOS has already rolled out, add `--windows-only` to publish a verified Windows
package for the same release.

Use the Linux runtime archive from that same workflow run for Kit. Keep its bundled libraries and
runtime dependencies beside the executable and verify the included revision and archive checksum.
Stage it on the private host and follow
[Kit's private Panther deployment procedure](https://github.com/TitleCat-Devs/titlecat/blob/main/kit/DEPLOY.md#private-panther-execution)
to pause new Panther turns briefly, switch the executable pin, and verify the private listener.
