import Link from "next/link";
import { notFound } from "next/navigation";
import { Armchair, ArrowLeft, CalendarClock, Globe, Inbox, ListChecks, Settings2, Tag } from "lucide-react";
import { getCalendar } from "@open-deltat/examples/actions/my-bookables";
import { calendarMeetingRequests } from "@open-deltat/examples/actions/meeting-requests";
import { myImports } from "@open-deltat/examples/actions/my-imports";
import { mySellerState } from "@open-deltat/examples/actions/payments";
import { guestMail } from "@open-deltat/examples/lib/guest-mail-live";
import { liveProtectedResourceMetadata } from "@open-deltat/examples/lib/mcp-live";
import { formatMoney } from "@open-deltat/examples/lib/money";
import { isPlace } from "@open-deltat/examples/lib/place-times";
import { publicBaseUrl } from "@open-deltat/examples/lib/public-base-url";
import { SITE } from "@/lib/seo";
import { CalendarReady } from "@/components/dashboard/calendar-ready";
import { CardPayments } from "@/components/dashboard/card-payments";
import { PlaceBookings } from "@/components/dashboard/place-bookings";
import { FloorEditor } from "@/components/floor/floor-editor";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AvailabilityEditor } from "@/components/dashboard/availability-editor";
import { liveBookings } from "@/components/dashboard/live-booking";
import { LiveSchedule } from "@/components/dashboard/live-schedule";
import { ShareLinks } from "@/components/dashboard/share-links";
import { BookingAccess } from "@/components/dashboard/booking-access";
import { BookingMode } from "@/components/dashboard/booking-mode";
import { MeetingInbox } from "@/components/dashboard/meeting-inbox";
import { SearchListing } from "@/components/dashboard/search-listing";
import { AmbientBackground } from "@/components/ambient-background";
import { OldCalendar } from "@/components/import/old-calendar";
import { DeleteCalendarButton, RenameField } from "@/components/dashboard/calendar-admin";

export const metadata = { title: "Manage calendar" };

export default async function ManageCalendarPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ new?: string; tab?: string }>;
}) {
  const { id } = await params;
  const { new: justMade, tab } = await searchParams;
  const result = await getCalendar(id);
  if (!result.ok) notFound();
  const { record, holds, closed } = result.value;
  const bookings = liveBookings(result.value);
  const price = record.priceCents === null ? null : formatMoney(record.priceCents, record.currency);
  const [inbox, seller, imports] = await Promise.all([calendarMeetingRequests(id), mySellerState(), myImports()]);
  const cameFrom = imports.find((i) => i.calendars.some((c) => c.id === id));
  const requests = inbox.ok ? inbox.value : [];
  const waiting = requests.filter((r) => r.status === "pending").length;
  const showRequests = record.bookingMode === "request" || requests.length > 0;
  // Tables are booked directly, so a calendar whose owner approves each meeting has no plan.
  const drawable = record.bookingMode === "instant";
  const mcp = liveProtectedResourceMetadata();
  const opened = tab === "settings" || (tab === "floor" && drawable) ? tab : null;

  return (
    <main className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-6 py-8">
      <AmbientBackground />
      {/* Header: identity, stats, and the public URL right there — no dialog to click through. */}
      <div className="flex flex-col gap-3">
        <Link href="/dashboard" className="text-muted-foreground hover:text-foreground flex w-fit items-center gap-1 text-xs">
          <ArrowLeft className="size-3.5" /> All calendars
        </Link>
        <div className="flex flex-col gap-3">
          <RenameField id={id} initialName={record.name} />
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="secondary" className="gap-1.5">
              <CalendarClock className="size-3" /> {record.slotMinutes}-min slots
            </Badge>
            <Badge variant="muted" className="gap-1.5">
              <Tag className="size-3" /> {price ?? "Free"}
            </Badge>
            <Badge variant="muted" className="gap-1.5">
              <Globe className="size-3" /> {record.timezone}
            </Badge>
          </div>
          {justMade === undefined ? (
            <ShareLinks path={`/b/${id}`} />
          ) : (
            <CalendarReady
              name={record.name}
              url={`${publicBaseUrl ?? SITE.url}/b/${id}`}
              asksFirst={record.bookingMode === "request"}
              next={
                record.floor
                  ? { label: "Arrange the floor plan", href: `/dashboard/c/${id}?tab=floor` }
                  : { label: "Let people find it in search", href: `/dashboard/c/${id}?tab=settings` }
              }
            />
          )}
        </div>
      </div>

      {cameFrom && !cameFrom.open ? <OldCalendar from={cameFrom} /> : null}

      {/* Bookings first: it's what an operator looks at daily. Availability and settings behind tabs. */}
      <Tabs key={opened} defaultValue={opened ?? (record.bookingMode === "request" ? "requests" : "bookings")}>
        <TabsList className="w-full max-sm:h-11 max-sm:justify-start max-sm:overflow-x-auto sm:w-auto max-sm:[&_button]:h-9 max-sm:[&_button]:px-2 max-sm:[&_svg]:hidden">
          {showRequests ? (
            <TabsTrigger value="requests">
              <Inbox /> Requests
              {waiting > 0 ? <Badge variant="default">{waiting}</Badge> : null}
            </TabsTrigger>
          ) : null}
          <TabsTrigger value="bookings">
            <ListChecks /> Bookings
          </TabsTrigger>
          {drawable ? (
            <TabsTrigger value="floor">
              <Armchair /> Floor plan
            </TabsTrigger>
          ) : null}
          <TabsTrigger value="availability">
            <CalendarClock /> Availability
          </TabsTrigger>
          <TabsTrigger value="settings">
            <Settings2 /> Settings
          </TabsTrigger>
        </TabsList>

        {showRequests ? (
          <TabsContent value="requests" className="pt-2">
            <MeetingInbox calendarId={id} timezone={record.timezone} initialRequests={requests} />
          </TabsContent>
        ) : null}

        <TabsContent value="bookings" className="pt-2">
          {isPlace(record) ? (
            <PlaceBookings place={record} initialBookings={bookings} initialHolds={holds} initialClosed={closed} mailOn={guestMail.on} />
          ) : (
            <LiveSchedule
              calendarId={id}
              open={record.notOpenYet === null}
              timezone={record.timezone}
              week={record.week}
              initialBookings={bookings}
              initialHolds={holds}
              initialClosed={closed}
              mailOn={guestMail.on}
            />
          )}
        </TabsContent>

        {/* Kept while another tab is open, so that a half-drawn room is not lost by looking something up. */}
        {drawable ? (
          <TabsContent value="floor" forceMount className="pt-2 data-[state=inactive]:hidden">
            <FloorEditor calendarId={id} floor={record.floor} priceLabel={price ?? "Free"} currency={record.currency} mcpUrl={mcp?.resource ?? null} />
          </TabsContent>
        ) : null}

        <TabsContent value="availability" className="pt-2">
          <AvailabilityEditor
            id={id}
            initialWeek={record.week}
            initialSlotMinutes={record.slotMinutes}
            initialPriceCents={record.priceCents}
            currency={record.currency}
          />
        </TabsContent>

        <TabsContent value="settings" className="flex flex-col gap-6 pt-2">
          <div className="flex flex-col gap-2">
            <h3 className="text-sm font-medium">How visitors book</h3>
            <BookingMode id={id} initial={record.bookingMode} />
          </div>
          <div className="flex flex-col gap-2 border-t pt-6">
            <h3 className="text-sm font-medium">Who can book</h3>
            <BookingAccess id={id} initial={record.requireLoginToBook} paid={(record.priceCents ?? 0) > 0} />
          </div>
          <div className="flex flex-col gap-2 border-t pt-6">
            <h3 className="text-sm font-medium">Search</h3>
            <SearchListing key={JSON.stringify(record.listing)} id={id} listing={record.listing} open={!record.notOpenYet} />
          </div>
          {seller === "unavailable" ? null : (
            <div className="flex flex-col gap-2 border-t pt-6">
              <h3 className="text-sm font-medium">Card payments (test mode, no real money)</h3>
              <CardPayments calendarId={id} state={seller} price={price} asksFirst={record.bookingMode === "request"} />
            </div>
          )}
          {cameFrom?.open ? (
            <div className="flex flex-col gap-2 border-t pt-6">
              <h3 className="text-sm font-medium">Your old calendar</h3>
              <OldCalendar from={cameFrom} />
            </div>
          ) : null}
          <p className="text-muted-foreground border-t pt-6 text-sm">
            Edit the name inline in the header above. The time zone ({record.timezone}) was set when the
            calendar was created and stays.
          </p>
          <div className="flex flex-col gap-2 border-t pt-6">
            <h3 className="text-destructive flex items-center gap-2 text-sm font-medium">Delete calendar</h3>
            <p className="text-muted-foreground text-xs">
              Removes the calendar and every booking on it. This cannot be undone.
              {seller === "ready" ? " Whoever paid for a time still ahead gets the money back." : null}
            </p>
            <DeleteCalendarButton id={id} name={record.name} mailOn={guestMail.on} broughtOver={cameFrom !== undefined} />
          </div>
        </TabsContent>
      </Tabs>
    </main>
  );
}
