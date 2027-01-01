/** The page address for the statistics. A share link opens the trip for anyone who has it, so
 * neither its token nor a trip id may leave the page. */
export function withoutTrip(address: string): string {
  const url = new URL(address);
  url.searchParams.delete("share");
  url.searchParams.delete("trip");
  return url.toString();
}
