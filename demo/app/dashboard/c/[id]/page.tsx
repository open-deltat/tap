import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, ArrowUpRight, CalendarClock, Globe, Inbox, LayoutGrid, ListChecks, Settings2, Tag, Users } from "lucide-react";
import { Button } from "@open-deltat/examples/components/ui/button";
import { getCalendar } from "@open-deltat/examples/actions/my-bookables";
import { calendarMeetingRequests } from "@open-deltat/examples/actions/meeting-requests";
import { myImports } from "@open-deltat/examples/actions/my-imports";
import { mySellerState } from "@open-deltat/examples/actions/payments";
import { whyNobodyCanBook } from "@open-deltat/examples/lib/booking-rules";
import { guestMail } from "@open-deltat/examples/lib/guest-mail-live";
import { liveProtectedResourceMetadata } from "@open-deltat/examples/lib/mcp-live";
import { getSessionPrincipal } from "@open-deltat/examples/lib/auth-session";
import { formatMoney } from "@open-deltat/examples/lib/money";
import { accountNames } from "@open-deltat/examples/lib/names-live";
import { guestsComeTo, ownName } from "@open-deltat/examples/lib/own-name";
import { isDrawn, isListed } from "@open-deltat/examples/lib/place-times";
import { SITE } from "@/lib/seo";
import { CalendarReady } from "@/components/dashboard/calendar-ready";
import { CardPayments } from "@/components/dashboard/card-payments";
import { PeopleBookings } from "@/components/dashboard/people-bookings";
import { PlaceBookings } from "@/components/dashboard/place-bookings";
import { FloorEditor } from "@/components/floor/floor-editor";
import { NoPlan } from "@/components/floor/no-plan";
import { PeopleEditor } from "@/components/people/people-editor";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AvailabilityEditor } from "@/components/dashboard/availability-editor";
import { liveBookings } from "@/components/dashboard/live-booking";
import { LiveSchedule } from "@/components/dashboard/live-schedule";
import { ShareLinks } from "@/components/dashboard/share-links";
import { BookingRulesForm } from "@/components/dashboard/booking-rules-form";
import { MeetingInbox } from "@/components/dashboard/meeting-inbox";
import { SearchListing } from "@/components/dashboard/search-listing";
import { UnderNameChoice } from "@/components/names/under-name-choice";
import { AmbientBackground } from "@/components/ambient-background";
import { TakeOut } from "@/components/export/take-out";
import { OldCalendar } from "@/components/import/old-calendar";
import { DeleteCalendarButton, RenameField } from "@/components/dashboard/calendar-admin";
import { ExampleInSearch } from "@/components/example/example-in-search";
import { ExampleMark } from "@/components/example/example-mark";
import { RemoveExample } from "@/components/example/remove-example";
import { gaveAwayOn, offerOf } from "@open-deltat/examples/actions/handover";
import { GaveAway } from "@/components/dashboard/gave-away";
import { GiveAway } from "@/components/dashboard/give-away";
import { NotLiveYet } from "@/components/dashboard/not-live-yet";

export const metadata = { title: "Manage calendar" };

export default async function ManageCalendarPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ new?: string; tab?: string; at?: string; table?: string }>;
}) {
  const { id } = await params;
  const { new: justMade, tab, at, table } = await searchParams;
  const time = Date.parse(String(at));
  const result = await getCalendar(id);
  if (!result.ok) {
    const gone = await gaveAwayOn(id);
    if (gone === null) notFound();
    return <GaveAway at={gone} />;
  }
  const { record, turnoverMinutes, places, holds, closed } = result.value;
  const now = Date.now();
  const nobodyCanBook = whyNobodyCanBook({ ...record, turnoverMinutes }, now);
  const bookings = liveBookings(result.value);
  const price = record.priceCents === null ? null : formatMoney(record.priceCents, record.currency);
  const [inbox, seller, imports] = await Promise.all([calendarMeetingRequests(id), mySellerState(), myImports()]);
  const offer = (await offerOf(id)) ?? { kind: "none" };
  const isPrepared = record.notOpenYet === "prepared";
  const cameFrom = imports.find((i) => i.calendars.some((c) => c.id === id));
  const requests = inbox.ok ? inbox.value : [];
  const waiting = requests.filter((r) => r.status === "pending").length;
  const showRequests = record.bookingMode !== "instant" || requests.length > 0;
  // Tables and people are booked directly, so a calendar whose owner approves each meeting has neither.
  // A calendar is either drawn or a list, and one that cannot have a plan says why under its tab.
  const drawable = record.bookingMode === "instant" && !isListed(record);
  const listable = record.bookingMode === "instant" && !isDrawn(record);
  const mcp = liveProtectedResourceMetadata();
  const opened = tab === "settings" || tab === "availability" || tab === "floor" || (tab === "people" && listable) ? tab : null;
  const shown = {
    initialBookings: bookings,
    initialHolds: holds,
    initialClosed: closed,
    initialTime: Number.isNaN(time) ? null : time,
    mailOn: guestMail.on,
  };
  const usualTab = record.bookingMode === "request" || waiting > 0 ? "requests" : "bookings";
  const startsAt = isPrepared && offer.kind === "taken" ? "availability" : offer.kind === "refused" ? "settings" : usualTab;
  const [person, own] = [await getSessionPrincipal(), ownName()];
  /** Where the owner's calendars are together, when they have such an address. */
  const address = (own?.kind === "open" ? own.address : person && accountNames.mine(person.principalId)?.address)?.split("://")[1];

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
            {record.example ? <ExampleMark /> : null}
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
          {record.example ? (
            <Button asChild variant="outline" className="h-11 self-start rounded-full px-5 sm:h-10">
              <Link href={`/b/${id}`}>
                See what guests see <ArrowUpRight />
              </Link>
            </Button>
          ) : justMade === undefined ? (
            <ShareLinks path={own ? `${guestsComeTo() ?? ""}/b/${id}` : `/b/${id}`} />
          ) : (
            <CalendarReady
              name={record.name}
              url={`${guestsComeTo() ?? SITE.url}/b/${id}`}
              asksFirst={record.bookingMode === "request"}
              next={
                isDrawn(record)
                  ? { label: "Arrange the floor plan", href: `/dashboard/c/${id}?tab=floor` }
                  : { label: "Let people find it in search", href: `/dashboard/c/${id}?tab=settings` }
              }
            />
          )}
        </div>
      </div>

      {cameFrom && !cameFrom.open ? <OldCalendar from={cameFrom} /> : null}
      {isPrepared ? <NotLiveYet id={id} offer={offer} deleteIt={<DeleteCalendarButton id={id} name={record.name} mailOn={guestMail.on} broughtOver={cameFrom !== undefined} />} /> : null}

      {/* Above the tabs, because the rules are under one of them and the hours under another. */}
      {nobodyCanBook ? <p className="max-w-xl text-sm text-pretty text-destructive">{nobodyCanBook}</p> : null}

      {/* Bookings first: it's what an operator looks at daily. Availability and settings behind tabs. */}
      <Tabs key={opened} defaultValue={opened ?? startsAt}>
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
          <TabsTrigger value="floor">
            <LayoutGrid /> Floor plan
          </TabsTrigger>
          {listable ? (
            <TabsTrigger value="people">
              <Users /> People or rooms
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
          {isDrawn(record) ? (
            <PlaceBookings place={record} initialTable={table} {...shown} />
          ) : isListed(record) ? (
            <PeopleBookings place={record} initialName={table} {...shown} />
          ) : (
            <LiveSchedule
              calendarId={id}
              opens={record.example ? "example" : record.notOpenYet ? "later" : "open"}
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
        <TabsContent value="floor" forceMount className="pt-2 data-[state=inactive]:hidden">
          {drawable ? (
            <FloorEditor
              calendarId={id}
              floor={isDrawn(record) ? record.floor : null}
              places={isDrawn(record) ? (record.floor.placesBefore ?? 1) : places}
              booked={bookings.filter((b) => b.listed && b.resourceId === id && b.end > now).length}
              priceLabel={price ?? "Free"}
              currency={record.currency}
              mcpUrl={mcp?.resource ?? null}
            />
          ) : (
            <NoPlan id={id} because={isListed(record) ? "list" : "approval"} />
          )}
        </TabsContent>
        {listable ? (
          <TabsContent value="people" forceMount className="pt-2 data-[state=inactive]:hidden">
            <PeopleEditor record={record} list={isListed(record) ? record.floor : null} bookingBase={guestsComeTo() ?? SITE.url} />
          </TabsContent>
        ) : null}

        <TabsContent value="availability" className="pt-2">
          <AvailabilityEditor
            id={id}
            initialWeek={record.week}
            initialSlotMinutes={record.slotMinutes}
            initialPriceCents={record.priceCents}
            currency={record.currency}
            ownHours={isListed(record) ? record.floor.items.filter((i) => i.week !== null).map((i) => i.name) : []}
          />
        </TabsContent>

        {/* Kept like the plan, so that half-written questions are not lost. */}
        <TabsContent value="settings" forceMount className="flex flex-col gap-6 pt-2 data-[state=inactive]:hidden">
          <div className="flex flex-col gap-5">
            <h2 className="text-lg font-semibold tracking-tight">Booking rules</h2>
            <BookingRulesForm record={record} turnoverMinutes={turnoverMinutes} />
          </div>
          {record.example ? (
            <div id="search" className="flex scroll-mt-20 flex-col gap-3 border-t pt-6">
              <h3 className="text-sm font-medium">How people would find it in search</h3>
              <ExampleInSearch record={record} />
            </div>
          ) : (
            <div className="flex flex-col gap-2 border-t pt-6">
              <h3 className="text-sm font-medium">Search</h3>
              <SearchListing key={JSON.stringify(record.listing)} id={id} listing={record.listing} open={!record.notOpenYet} />
            </div>
          )}
          {address && !record.example ? (
            <div className="flex flex-col gap-2 border-t pt-6">
              <h3 className="text-sm font-medium">Your short address</h3>
              <UnderNameChoice id={id} initial={record.underName} inSearch={record.listing !== null} address={address} />
            </div>
          ) : null}
          {record.example ? (
            price === null ? null : (
              <div id="payments" className="flex scroll-mt-20 flex-col gap-2 border-t pt-6">
                <h3 className="text-sm font-medium">Card payments</h3>
                <p className="max-w-prose text-sm text-pretty">
                  Guests would pay {price} by card when they book, and get all of it back if they cancel before it starts.
                </p>
              </div>
            )
          ) : seller === "unavailable" ? null : (
            <div className="flex flex-col gap-2 border-t pt-6">
              <h3 className="text-sm font-medium">Card payments (test mode, no real money)</h3>
              <CardPayments calendarId={id} state={seller} price={price} mode={record.bookingMode} />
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
          {record.example ? (
            <div className="border-t pt-6">
              <RemoveExample />
            </div>
          ) : (
            <>
              <div className="flex flex-col gap-2 border-t pt-6">
                <h3 className="text-sm font-medium">Take this calendar with you</h3>
                <TakeOut calendarId={id}>Download this calendar</TakeOut>
              </div>
              <div className="flex flex-col gap-2 border-t pt-6">
                <h3 className="text-sm font-medium">Give this calendar to somebody else</h3>
                <GiveAway id={id} name={record.name} timezone={record.timezone} offer={offer} isClosed={record.notOpenYet !== null} />
              </div>
              <div className="flex flex-col gap-2 border-t pt-6">
                <h3 className="text-destructive flex items-center gap-2 text-sm font-medium">Delete calendar</h3>
                <p className="text-muted-foreground text-xs">
                  Removes the calendar and every booking on it. This cannot be undone.
                  {seller === "ready" ? " Whoever paid for a time still ahead gets the money back." : null}
                </p>
                <DeleteCalendarButton id={id} name={record.name} mailOn={guestMail.on} broughtOver={cameFrom !== undefined} />
              </div>
            </>
          )}
        </TabsContent>
      </Tabs>
    </main>
  );
}
