import type { TripState } from "@rasta/shared";
import { StatusChip, type ChipTone } from "../../components/ui";
import { STATE_ICON } from "./labels";

/** Which tone a trip's state gets. Red is not used for a ride's state: it is kept for SOS and urgent alerts. */
export function stateTone(state: TripState): ChipTone {
  switch (state) {
    case "completed":
    case "assigned":
      return "ok";
    case "exception":
    case "reassigned":
    case "no_show":
      return "warn";
    case "scheduled":
    case "skipped":
    case "cancelled":
      return "neutral";
    default:
      return "progress"; // under way
  }
}

/** A trip's state as an icon and words. */
export function TripChip({ state, label }: { state: TripState; label: string }) {
  return <StatusChip tone={stateTone(state)} icon={STATE_ICON[state]} label={label} />;
}
