import type {
  PersonSpend,
  SpendRanges,
  SpendSplit,
} from "@sentry/junior/api/schema";
import { Link } from "react-router";

import { EmptyTelemetry } from "../../components/EmptyTelemetry";
import { ChartHeader } from "../../components/charts/ChartHeader";
import {
  timeRangeDetail,
  type TimeRangeDays,
} from "../../components/controls/TimeRangeSelector";
import { Card } from "../../components/layout/Card";
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "../../components/ui/table";
import { formatCostSummary, peoplePath } from "../../format";

const COLUMNS = [
  "Person",
  "AI Gateway",
  "Personal subscriptions",
  "Total",
] as const;

const NUMBER_CELL = "text-right font-sans text-xs tabular-nums";

function formatCost(value: number): string {
  return formatCostSummary({ total: value }) || "$0.00";
}

function addSplit(total: SpendSplit, split: SpendSplit): SpendSplit {
  return {
    gatewayCostUsd: total.gatewayCostUsd + split.gatewayCostUsd,
    subscriptionCostUsd: total.subscriptionCostUsd + split.subscriptionCostUsd,
    totalCostUsd: total.totalCostUsd + split.totalCostUsd,
  };
}

function SplitCells(props: { split: SpendSplit }) {
  return (
    <>
      <TableCell className={NUMBER_CELL}>
        {formatCost(props.split.gatewayCostUsd)}
      </TableCell>
      <TableCell className={NUMBER_CELL}>
        {formatCost(props.split.subscriptionCostUsd)}
      </TableCell>
      <TableCell className={NUMBER_CELL}>
        {formatCost(props.split.totalCostUsd)}
      </TableCell>
    </>
  );
}

/**
 * List each person's Turn model spend in the selected range, split into what
 * AI Gateway billed and what their own subscription paid, then the overhead
 * of Turns with no verified person and the total of both. Guardian and helper
 * model calls are not Turn spend.
 */
export function PersonSpendBreakdown(props: {
  overhead: SpendRanges;
  people: readonly PersonSpend[];
  range: TimeRangeDays;
}) {
  const people = props.people
    .map((person) => ({ person, split: person.ranges[props.range] }))
    .filter(({ split }) => split.totalCostUsd > 0)
    .sort((a, b) => b.split.totalCostUsd - a.split.totalCostUsd);
  const overhead = props.overhead[props.range];
  const total = people.reduce((sum, { split }) => addSplit(sum, split), {
    ...overhead,
  });
  return (
    <Card>
      <ChartHeader
        description="Estimated Turn model spend, without Guardian and helper calls. Personal subscriptions count Turns since per-person subscription tracking began; earlier Turns show under AI Gateway."
        title="Turn spend by person"
      />
      {total.totalCostUsd > 0 ? (
        <div className="px-4 pt-1 pb-2 sm:px-5">
          <Table
            aria-label={`Turn model spend by person in the ${timeRangeDetail(props.range)}`}
            className="min-w-160 table-fixed"
          >
            <colgroup>
              <col />
              <col className="w-40" />
              <col className="w-40" />
              <col className="w-40" />
            </colgroup>
            <TableHeader>
              <TableRow>
                {COLUMNS.map((column, index) => (
                  <TableHead
                    className={index ? "text-right" : "pl-0"}
                    key={column}
                    scope="col"
                  >
                    {column}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {people.map(({ person, split }) => (
                <TableRow key={person.userId}>
                  <TableCell className="truncate pl-0 font-sans text-xs">
                    <Link
                      className="text-dashboard-text no-underline hover:underline"
                      title={person.email}
                      to={peoplePath(person.email)}
                    >
                      {person.name ?? person.email}
                    </Link>
                  </TableCell>
                  <SplitCells split={split} />
                </TableRow>
              ))}
              <TableRow className="border-t border-dashboard-border">
                <TableCell className="truncate pl-0 font-sans text-xs text-dashboard-text-muted">
                  Automations, events & other
                </TableCell>
                <SplitCells split={overhead} />
              </TableRow>
            </TableBody>
            <TableFooter className="border-dashboard-border">
              <TableRow className="hover:bg-transparent">
                <TableCell className="pl-0 font-sans text-xs font-medium">
                  Total
                </TableCell>
                <SplitCells split={total} />
              </TableRow>
            </TableFooter>
          </Table>
        </div>
      ) : (
        <EmptyTelemetry>No model spend recorded in this period.</EmptyTelemetry>
      )}
    </Card>
  );
}
