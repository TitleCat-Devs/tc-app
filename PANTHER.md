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
  the header or a standalone `/private` or `/public` command changes team visibility. Strip
  input attachments and redact individual credentials before publishing prompts and final replies.
  Share generated results only from completed T3 display items. Keep source paths and signed URLs
  on the owner’s device. A team link identifies the publication and never grants access by itself.
- The desktop can approve a distinct, revocable agent grant during workspace sign-in. Only the
  embedded primary server can use that path. T3 owns the gateway credentials. Never copy a
  workspace token into a provider, server setting, URL or prompt. A remote machine needs its
  own authorization. The service checks each read and write, including access to linked issues.
  Visibility of a checkpoint, conversation or company alone grants no access to linked records.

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
