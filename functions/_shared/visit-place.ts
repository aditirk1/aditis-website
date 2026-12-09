/**
 * How much of Cloudflare's IP location to trust for one visit.
 *
 * IP geolocation is only as good as the network the visitor is on. Home
 * broadband usually lands in the right city; mobile carriers, Apple's Private
 * Relay, VPNs and cloud hosts land wherever their equipment is registered.
 * Rather than record a confident wrong city, each visit is placed at the
 * finest level the evidence supports:
 *
 *   city     — nothing suggests the IP location is off.
 *   region   — a network known to mislocate cities (relay, VPN, host, carrier).
 *              The state/province is still usually right.
 *   country  — the browser's clock is a few hours off the IP's time zone, so
 *              the IP sits somewhere else in the same broad area.
 *   withheld — the browser's clock is more than MAX_SAME_COUNTRY_GAP_MIN off,
 *              which in practice means a VPN or relay in another country. The
 *              visit counts toward the total but not toward any place.
 *
 * Nothing here stores anything new: the browser time zone and network owner
 * are only compared, never saved.
 */

export type PlacePrecision = 'city' | 'region' | 'country' | 'withheld';

export interface PlaceVerdict {
	precision: PlacePrecision;
	/** Short machine-readable reason, returned to the client for debugging. */
	why: 'ok' | 'tz-far' | 'tz-near' | 'relay-or-host' | 'mobile' | 'no-tz';
}

/**
 * Larger than this between the browser clock and the IP's zone and the IP is
 * treated as being in another country. Three hours keeps a whole continental
 * country (US Eastern to Pacific) on the "same country" side.
 */
const MAX_SAME_COUNTRY_GAP_MIN = 180;

/**
 * Networks whose IPs geolocate to the provider, not the person: Apple Private
 * Relay egress (Cloudflare, Akamai, Fastly), commercial VPNs and cloud hosts.
 */
const RELAY_OR_HOST =
	/private relay|\bapple\b|cloudflare|akamai|fastly|nordvpn|expressvpn|express vpn|mullvad|proton|surfshark|private internet access|cyberghost|windscribe|m247|datacamp|zscaler|amazon|\baws\b|google cloud|google llc|microsoft|azure|digitalocean|linode|akamai connected cloud|vultr|choopa|ovh|hetzner|oracle|leaseweb|contabo|scaleway/i;

/**
 * Mobile carriers: their IPs usually resolve to a regional hub city. Only
 * networks registered as mobile-only are listed (Cellco is Verizon Wireless,
 * not Fios). Carriers that share one network name with their home broadband,
 * such as Orange, Vodafone or Telstra, are left out on purpose, so their home
 * users keep their city.
 */
const MOBILE_CARRIER =
	/cellco|verizon wireless|t-mobile|tmobile|at&t mobility|sprint|us cellular|reliance jio|vodafone idea|bell mobility|ee limited|hutchison|china mobile|ntt docomo/i;

/** An IANA time zone name as sent by the browser, or null if it isn't one. */
export function parseBrowserTz(raw: unknown): string | null {
	if (typeof raw !== 'string') return null;
	const tz = raw.trim();
	if (tz.length < 3 || tz.length > 64) return null;
	if (!/^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+){0,2}$/.test(tz)) return null;
	return tz;
}

/**
 * Minutes east of UTC for a zone at a given instant, or null if the runtime
 * doesn't know the zone. Comparing offsets, not names, so that equivalent
 * zones (America/Detroit vs America/New_York, Asia/Calcutta vs Asia/Kolkata)
 * count as the same.
 */
export function tzOffsetMinutes(tz: string, at: Date): number | null {
	try {
		const part = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'longOffset' })
			.formatToParts(at)
			.find((p) => p.type === 'timeZoneName')?.value;
		if (!part) return null;
		if (part === 'GMT' || part === 'UTC') return 0;
		const m = /^(?:GMT|UTC)([+-])(\d{1,2})(?::?(\d{2}))?$/.exec(part);
		if (!m) return null;
		const mins = Number(m[2]) * 60 + Number(m[3] ?? 0);
		return m[1] === '-' ? -mins : mins;
	} catch {
		return null;
	}
}

export function classifyPlace(input: {
	/** Cloudflare's time zone for the IP (request.cf.timezone). */
	ipTz?: string | null;
	/** The browser's own time zone, from the visit request body. */
	browserTz?: string | null;
	/** Cloudflare's name for the network that owns the IP (request.cf.asOrganization). */
	asOrganization?: string | null;
	at?: Date;
}): PlaceVerdict {
	const at = input.at ?? new Date();

	if (input.ipTz && input.browserTz) {
		const ip = tzOffsetMinutes(input.ipTz, at);
		const browser = tzOffsetMinutes(input.browserTz, at);
		if (ip !== null && browser !== null) {
			const gap = Math.abs(ip - browser);
			if (gap > MAX_SAME_COUNTRY_GAP_MIN) return { precision: 'withheld', why: 'tz-far' };
			if (gap > 0) return { precision: 'country', why: 'tz-near' };
		}
	}

	const org = input.asOrganization ?? '';
	if (org && RELAY_OR_HOST.test(org)) return { precision: 'region', why: 'relay-or-host' };
	if (org && MOBILE_CARRIER.test(org)) return { precision: 'region', why: 'mobile' };

	return { precision: 'city', why: input.browserTz ? 'ok' : 'no-tz' };
}
