/** "Europe/Berlin" reads as "Berlin", beside the entry in the settings; the full name is in the entry. */
export function zoneLabel(timezone: string): string {
  return (timezone.split('/').at(-1) ?? timezone).replace(/_/g, ' ');
}
