import type { ComboboxOption } from '../components/ui/Combobox';

const FALLBACK_TIMEZONES = [
  'UTC',
  'Pacific/Honolulu',
  'America/Anchorage',
  'America/Los_Angeles',
  'America/Denver',
  'America/Chicago',
  'America/New_York',
  'America/Sao_Paulo',
  'Europe/London',
  'Europe/Berlin',
  'Europe/Paris',
  'Europe/Istanbul',
  'Africa/Cairo',
  'Asia/Dubai',
  'Asia/Kolkata',
  'Asia/Bangkok',
  'Asia/Jakarta',
  'Asia/Makassar',
  'Asia/Jayapura',
  'Asia/Singapore',
  'Asia/Hong_Kong',
  'Asia/Shanghai',
  'Asia/Tokyo',
  'Asia/Seoul',
  'Australia/Sydney',
  'Pacific/Auckland',
];

export function getLocalTimeZone(): string {
  try {
    const resolved = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (resolved && resolved.trim()) return resolved.trim();
  } catch {
    // Fallback below
  }
  return 'UTC';
}

function getAllIanaTimeZones(): string[] {
  try {
    const intlAny = Intl as unknown as { supportedValuesOf?: (key: string) => string[] };
    if (typeof intlAny.supportedValuesOf === 'function') {
      const list = intlAny.supportedValuesOf('timeZone');
      if (Array.isArray(list) && list.length > 0) return list;
    }
  } catch {
    // Fallback below
  }
  return FALLBACK_TIMEZONES;
}

function formatOffsetForTimeZone(tz: string, now: Date): string {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      timeZoneName: 'shortOffset',
    }).formatToParts(now);
    const tzPart = parts.find((p) => p.type === 'timeZoneName')?.value;
    if (!tzPart) return '';
    if (tzPart === 'GMT' || tzPart === 'UTC') return 'UTC+00:00';
    return tzPart.replace(/^GMT/, 'UTC');
  } catch {
    return '';
  }
}

let cachedBaseOptions: { localTz: string; options: ComboboxOption[] } | null = null;

/**
 * Returns searchable IANA timezone options for Combobox, with the user's
 * system local timezone pinned at the top and current UTC offsets shown.
 */
export function getTimeZoneOptions(currentValue?: string): ComboboxOption[] {
  const localTz = getLocalTimeZone();

  if (!cachedBaseOptions || cachedBaseOptions.localTz !== localTz) {
    const now = new Date();
    const seen = new Set<string>();
    const options: ComboboxOption[] = [];

    const pushZone = (tz: string, group: string, badge?: string) => {
      if (!tz || seen.has(tz)) return;
      seen.add(tz);
      const offset = formatOffsetForTimeZone(tz, now);
      options.push({
        value: tz,
        label: tz.replace(/_/g, ' '),
        sublabel: offset || undefined,
        badge,
        group,
      });
    };

    pushZone(localTz, 'System', 'Local');
    pushZone('UTC', 'System');

    for (const tz of getAllIanaTimeZones()) {
      const region = tz.includes('/') ? tz.split('/')[0] : 'Other';
      pushZone(tz, region);
    }

    cachedBaseOptions = { localTz, options };
  }

  const trimmed = (currentValue || '').trim();
  if (trimmed && !cachedBaseOptions.options.some((o) => o.value === trimmed)) {
    return [
      {
        value: trimmed,
        label: trimmed.replace(/_/g, ' '),
        sublabel: formatOffsetForTimeZone(trimmed, new Date()) || 'Custom',
        group: 'Current',
      },
      ...cachedBaseOptions.options,
    ];
  }

  return cachedBaseOptions.options;
}
