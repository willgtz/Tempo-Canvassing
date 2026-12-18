import { Skeleton } from "@/components/ui/skeleton";

// Loading placeholder shaped like the Appointments and Site Survey
// calendars (toolbar row, then a few cards), so switching tabs shows the
// page's outline instantly and the real content drops into place.
export function CalendarSkeleton() {
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-2 px-2 pb-1 pt-2 sm:px-3 md:px-6 md:pt-3">
      <div className="flex items-center gap-1.5">
        <Skeleton className="h-9 w-9 rounded-full" />
        <Skeleton className="h-9 w-9 rounded-full" />
        <Skeleton className="h-5 w-24" />
        <div className="flex-1" />
        <Skeleton className="h-8 w-16 rounded-full" />
        <Skeleton className="h-8 w-8 rounded-full" />
        <Skeleton className="h-8 w-8 rounded-full" />
        <Skeleton className="h-8 w-8 rounded-full" />
      </div>
      <Skeleton className="h-3 w-24" />
      {Array.from({ length: 4 }, (_, i) => (
        <Skeleton key={i} className="h-24 rounded-xl" />
      ))}
    </div>
  );
}
