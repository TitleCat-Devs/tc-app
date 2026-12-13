import { ExternalLinkIcon, FileSearchIcon } from "lucide-react";

import { Button } from "../../components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../../components/ui/empty";
import { PantherPage } from "../PantherPage";
import { PantherLink } from "../panel/pantherRouter";
import { TITLECAT_SITE_URL } from "./openTitlecatBrowser";

// The workspace layout handles /titlecat when the environment can host a browser.
export function TitlecatSitePage() {
  return (
    <PantherPage title="TitleCat">
      <TitlecatSiteFallback />
    </PantherPage>
  );
}

export function TitlecatSiteFallback() {
  return (
    <Empty className="flex-1">
      <EmptyHeader>
        <EmptyTitle>TitleCat files</EmptyTitle>
        <EmptyDescription>
          Search records here in Panther or open the full TitleCat site in a new tab.
        </EmptyDescription>
      </EmptyHeader>
      <div className="flex flex-wrap justify-center gap-2">
        <Button size="sm" render={<PantherLink to="/records" />}>
          <FileSearchIcon />
          Find records
        </Button>
        <Button
          size="sm"
          variant="outline"
          render={<a href={TITLECAT_SITE_URL} target="_blank" rel="noreferrer" />}
        >
          Open TitleCat
          <ExternalLinkIcon />
        </Button>
      </div>
    </Empty>
  );
}
