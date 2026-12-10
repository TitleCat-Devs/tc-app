# Panther

Panther is TitleCat's fork of T3 Code. It adds a company workspace (Home, CRM, Mail, Calendar, Slack,
TitleCat, Google Meet) on top of T3 Code and merges upstream every week
(`.github/workflows/panther-upstream-sync.yml`). Every Panther change should keep that merge cheap.

## Where Panther code lives

- `apps/web/src/panther/`: the workspace UI, one folder per section. Its routes are the
  `apps/web/src/routes/_chat.{home,crm.*,mail,calendar,slack,titlecat}.tsx` files.
- `apps/desktop/src/panther/`: Google Meet windows and the Granola companion bridge.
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
- Build on T3's own threads instead of adding server RPCs. Item briefs
  (`apps/web/src/panther/ai/briefThread.ts`) are ordinary threads in the No project that ask for
  structured output (`outputSchema`), tagged `panther-brief`, which every client hides from thread lists
  (`FORK_HIDDEN_THREAD_TAGS`), archived once read and deleted after a week. Opening one from a
  brief untags it into an ordinary session. The TitleCat admin server keeps each brief per employee and item
  version (`/api/briefs`), so a brief is written again only when its item changes.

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
