import { Link } from "react-router";
import type { PluginUserPageLink } from "@sentry/junior-plugin-api";

import { Card } from "../../components/layout/Card";
import { buttonVariants } from "../../components/ui/button";
import { toolboxHeadingClass } from "../toolbox/toolboxParts";
import { pluginUserPagePath } from "../user/pluginUserPageRoutes";

/**
 * List the admin setup pages of plugins, such as Google Workspace. Each row
 * keeps its text selectable and links out with an explicit Configure action.
 */
export function AdminPluginPages(props: { pages: PluginUserPageLink[] }) {
  if (props.pages.length === 0) return null;
  return (
    <Card padding="md">
      <h3 className={toolboxHeadingClass}>Setup pages</h3>
      <ul className="m-0 mt-3 grid list-none divide-y divide-dashboard-border-subtle p-0">
        {props.pages.map((page) => (
          <li
            className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3 first:pt-0 last:pb-0"
            key={`${page.pluginName}:${page.id}`}
          >
            <div className="min-w-0 flex-1">
              <div className="font-sans text-xs font-medium text-dashboard-text-muted">
                {page.pluginDisplayName}
              </div>
              <div className="mt-0.5 text-sm font-medium text-dashboard-text">
                {page.label}
              </div>
              {page.description ? (
                <p className="mt-0.5 mb-0 text-xs text-dashboard-text-muted">
                  {page.description}
                </p>
              ) : null}
            </div>
            <Link
              aria-label={`Configure ${page.label}`}
              className={buttonVariants({ variant: "outline" })}
              to={pluginUserPagePath(page.pluginName, page.id)}
            >
              Configure
            </Link>
          </li>
        ))}
      </ul>
    </Card>
  );
}
