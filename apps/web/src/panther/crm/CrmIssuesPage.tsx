import { usePantherLocation } from "../panel/pantherRouter";
import { RefreshButton, TitlecatQueryView } from "../PantherPage";
import { useTitlecatQuery } from "../useTitlecatQuery";
import type { CrmIssueView } from "./crmApi";
import { fetchViewIssues, MY_ISSUES, reloadCrmLists, useCrmMyIssues, useCrmViews } from "./crmData";
import { CRM_REASON, CrmEmpty, CrmPage, IssueList } from "./CrmParts";

/** `/crm`: one issue view, chosen in the sidebar. */
export function CrmIssuesPage() {
  const { searchParams } = usePantherLocation();
  const viewId = searchParams.get("view") || MY_ISSUES;
  const views = useCrmViews();
  const saved =
    viewId === MY_ISSUES || views.status !== "ready"
      ? undefined
      : views.data.find((view) => view.id === viewId);
  const title = viewId === MY_ISSUES ? "My issues" : (saved?.name ?? "Issues");

  return (
    <CrmPage title={title} actions={<RefreshButton onClick={reloadCrmLists} />}>
      {viewId === MY_ISSUES ? (
        <MyIssues />
      ) : (
        <TitlecatQueryView state={views} reason={CRM_REASON}>
          {() =>
            saved ? (
              <SavedViewIssues key={saved.id} view={saved} />
            ) : (
              <CrmEmpty>This view was removed or isn’t shared with you.</CrmEmpty>
            )
          }
        </TitlecatQueryView>
      )}
    </CrmPage>
  );
}

function MyIssues() {
  const issues = useCrmMyIssues();
  return (
    <TitlecatQueryView state={issues} reason={CRM_REASON}>
      {(data) => <IssueList issues={data.items} empty="No open issues are assigned to you." />}
    </TitlecatQueryView>
  );
}

function SavedViewIssues({ view }: { readonly view: CrmIssueView }) {
  const issues = useTitlecatQuery(`crm-view:${view.id}:${JSON.stringify(view.state)}`, (signal) =>
    fetchViewIssues(view, signal),
  );
  return (
    <TitlecatQueryView state={issues} reason={CRM_REASON}>
      {(page) => (
        <>
          <IssueList issues={page.nodes} empty="No issues match this view." />
          {page.pageInfo.hasNextPage ? (
            <p className="text-center text-muted-foreground text-xs">
              Showing the first {page.nodes.length} issues.
            </p>
          ) : null}
        </>
      )}
    </TitlecatQueryView>
  );
}
