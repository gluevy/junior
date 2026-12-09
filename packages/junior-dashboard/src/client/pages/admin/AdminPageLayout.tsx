import type { ReactNode } from "react";

import { anchorTitleId } from "../../components/layout/AnchorHeading";
import { PageHeader } from "../../components/layout/PageHeader";
import { PageLayout } from "../../components/layout/PageLayout";
import { SectionIntro } from "../../components/layout/SectionIntro";

/**
 * Put the Admin sections on one scrolling page under the Admin heading, like
 * Settings. The pane lists the sections.
 */
export function AdminPageLayout(props: {
  children: ReactNode;
  description: ReactNode;
}) {
  return (
    <PageLayout>
      <div className="grid w-full max-w-3xl min-w-0 gap-12">
        <PageHeader description={props.description} title="Admin" />
        {props.children}
      </div>
    </PageLayout>
  );
}

/**
 * One Admin section, named by its `NAV_PAGES` entry so the pane and ⌘K list
 * it. Links reach it with `#anchor`. `aside`, such as a status chip, sits
 * beside the title.
 */
export function AdminSection(props: {
  aside?: ReactNode;
  children: ReactNode;
  description: ReactNode;
  page: { anchor: string; label: string };
}) {
  return (
    <section
      aria-labelledby={anchorTitleId(props.page.anchor)}
      className="grid min-w-0 gap-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <SectionIntro
          anchor={props.page.anchor}
          className="min-w-0 flex-1"
          description={props.description}
          title={props.page.label}
        />
        {props.aside ? (
          <div className="flex shrink-0 items-center gap-2">{props.aside}</div>
        ) : null}
      </div>
      {props.children}
    </section>
  );
}
