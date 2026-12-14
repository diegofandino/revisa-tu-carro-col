import { DashboardSkeleton } from "@/components/skeleton/route-skeletons";

/** Shown at once while /panel renders (its own route group, so it does not cover other panel routes). */
export default function DashboardLoading() {
  return <DashboardSkeleton />;
}
