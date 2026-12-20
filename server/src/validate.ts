import { centeredCrop, probeImage } from "./images";
import { slotSize, type SlotName } from "./slots";
import type {
  BarcodeFormat,
  FeaturedActionType,
  FieldCategory,
  PassField,
  PassSpec,
  PassStyle,
  PersonalizationField,
  PreferredStyleScheme,
  SharingMethod,
  TransitType,
} from "./types";

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

const STYLES: PassStyle[] = [
  "generic",
  "storeCard",
  "coupon",
  "eventTicket",
  "boardingPass",
  "posterGeneric",
];
const BARCODE_FORMATS: BarcodeFormat[] = [
  "PKBarcodeFormatQR",
  "PKBarcodeFormatPDF417",
  "PKBarcodeFormatAztec",
  "PKBarcodeFormatCode128",
  "PKBarcodeFormatEAN13",
  "PKBarcodeFormatCode39",
  "PKBarcodeFormatCodabar",
  "PKBarcodeFormatI2of5",
];
const TRANSIT_TYPES: TransitType[] = [
  "PKTransitTypeAir",
  "PKTransitTypeBoat",
  "PKTransitTypeBus",
  "PKTransitTypeTrain",
  "PKTransitTypeGeneric",
];
const FIELD_CATEGORIES: FieldCategory[] = [
  "header",
  "primary",
  "secondary",
  "auxiliary",
  "back",
  "additionalInfo",
  "footer",
];
const FEATURED_ACTION_TYPES: FeaturedActionType[] = [
  "viewSchedule",
  "watchTrailer",
  "listenToMusic",
  "call",
  "place",
  "addToBalance",
  "order",
  "shop",
  "membershipBenefits",
  "bookAppointment",
  "bookCar",
  "bookFlight",
  "bookStay",
  "viewOffersRewards",
];
const STYLE_SCHEMES: PreferredStyleScheme[] = [
  "posterEventTicket",
  "eventTicket",
  "boardingPass",
  "semanticBoardingPass",
];
const PERSONALIZATION_FIELDS: PersonalizationField[] = [
  "PKPassPersonalizationFieldName",
  "PKPassPersonalizationFieldPostalCode",
  "PKPassPersonalizationFieldEmailAddress",
  "PKPassPersonalizationFieldPhoneNumber",
];

export const MAX_IMAGE_MEGABYTES = 4;
export const MAX_IMAGE_BYTES = MAX_IMAGE_MEGABYTES * 1024 * 1024;
const MAX_TOTAL_IMAGE_BYTES = 24 * 1024 * 1024;
/** Wallet's largest rendition; every source must cover it without enlarging. */
const LARGEST_SCALE = 3;

const HEX_COLOR = /^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const RGB_COLOR = /^rgb\(\s*(?:\d{1,3})\s*,\s*(?:\d{1,3})\s*,\s*(?:\d{1,3})\s*\)$/;
const LANGUAGE = /^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})?$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertOptionalString(
  value: unknown,
  path: string,
  max = 2_000
): asserts value is string | undefined {
  if (value !== undefined && (typeof value !== "string" || value.length > max)) {
    throw new ApiError(400, `${path} must be a string of at most ${max} characters`);
  }
}

function assertFiniteNumber(value: unknown, path: string): asserts value is number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new ApiError(400, `${path} must be a finite number`);
  }
}

function assertDateString(value: unknown, path: string): asserts value is string {
  if (typeof value !== "string" || !value || Number.isNaN(Date.parse(value))) {
    throw new ApiError(400, `${path} must be an ISO-8601 date`);
  }
}

/** Normalize #RGB / #RRGGBB / rgb(r, g, b) to the rgb() string pass.json wants. */
export function toRgbString(color: string): string {
  const trimmed = color.trim();
  if (RGB_COLOR.test(trimmed)) {
    const channels = trimmed.match(/\d+/g)?.map(Number) ?? [];
    if (channels.length === 3 && channels.every((channel) => channel <= 255)) {
      return `rgb(${channels[0]}, ${channels[1]}, ${channels[2]})`;
    }
  }
  const match = HEX_COLOR.exec(trimmed);
  if (!match) {
    throw new ApiError(400, `Invalid color "${color}" — use #RRGGBB or rgb(r, g, b)`);
  }
  let hex = match[1];
  if (hex.length === 3) hex = hex.split("").map((character) => character + character).join("");
  return `rgb(${parseInt(hex.slice(0, 2), 16)}, ${parseInt(hex.slice(2, 4), 16)}, ${parseInt(hex.slice(4, 6), 16)})`;
}

function validateFields(fields: unknown, path = "fields"): Partial<Record<FieldCategory, PassField[]>> {
  if (fields === undefined) return {};
  if (!isRecord(fields)) {
    throw new ApiError(400, `${path} must be an object keyed by category`);
  }
  const out: Partial<Record<FieldCategory, PassField[]>> = {};
  for (const [category, list] of Object.entries(fields)) {
    if (!FIELD_CATEGORIES.includes(category as FieldCategory)) {
      throw new ApiError(400, `Unknown field category "${category}"`);
    }
    if (!Array.isArray(list)) throw new ApiError(400, `${path}.${category} must be an array`);
    const max = category === "back" || category === "additionalInfo" ? 20 : 10;
    if (list.length > max) throw new ApiError(400, `${path}.${category} allows at most ${max} fields`);
    const cleaned: PassField[] = [];
    list.forEach((candidate, index) => {
      if (!isRecord(candidate)) throw new ApiError(400, `${path}.${category}[${index}] must be an object`);
      const value = candidate.value;
      if ((typeof value !== "string" && typeof value !== "number") || value === "" || (typeof value === "number" && !Number.isFinite(value))) {
        throw new ApiError(400, `${path}.${category}[${index}].value must be text or a finite number`);
      }
      const key = typeof candidate.key === "string" && candidate.key ? candidate.key : `${category}-${index + 1}`;
      assertOptionalString(candidate.label, `${path}.${category}[${index}].label`, 500);
      cleaned.push({ ...candidate, key, value } as PassField);
    });
    if (cleaned.length) out[category as FieldCategory] = cleaned;
  }
  return out;
}

/** The two category restrictions Wallet ties to a style, plus the poster footer cap. */
function assertFieldsFitStyle(
  fields: Partial<Record<FieldCategory, PassField[]>>,
  style: PassStyle,
  prefix = ""
): void {
  if (fields.additionalInfo?.length && style !== "eventTicket") {
    throw new ApiError(400, `${prefix}additionalInfo fields require the eventTicket style`);
  }
  if (fields.footer?.length && style !== "posterGeneric") {
    throw new ApiError(400, `${prefix}footer fields require the posterGeneric style`);
  }
  if ((fields.footer?.length ?? 0) > 1) {
    throw new ApiError(400, `${prefix}posterGeneric renders a single footer field — provide at most one`);
  }
}

export interface ValidatedAdditionalStyle {
  style: PassStyle;
  fields: Partial<Record<FieldCategory, PassField[]>>;
  transitType?: TransitType;
}

const MAX_ADDITIONAL_STYLES = STYLES.length - 1;

function validateAdditionalStyles(spec: PassSpec): ValidatedAdditionalStyle[] {
  if (spec.additionalStyles === undefined) return [];
  if (!Array.isArray(spec.additionalStyles) || spec.additionalStyles.length > MAX_ADDITIONAL_STYLES) {
    throw new ApiError(400, `additionalStyles must be an array of at most ${MAX_ADDITIONAL_STYLES} entries`);
  }
  const seen = new Set<PassStyle>([spec.style]);
  return spec.additionalStyles.map((entry, index) => {
    const path = `additionalStyles[${index}]`;
    if (!isRecord(entry)) throw new ApiError(400, `${path} must be an object`);
    const style = entry.style as PassStyle;
    if (!STYLES.includes(style)) throw new ApiError(400, `${path}.style must be one of ${STYLES.join(", ")}`);
    if (style === spec.style) throw new ApiError(400, `${path}.style duplicates the pass style "${style}"`);
    if (seen.has(style)) throw new ApiError(400, `${path}.style "${style}" appears more than once`);
    seen.add(style);
    let transitType: TransitType | undefined;
    if (entry.transitType !== undefined) {
      if (style !== "boardingPass") throw new ApiError(400, `${path}.transitType only applies to the boardingPass style`);
      if (!TRANSIT_TYPES.includes(entry.transitType as TransitType)) throw new ApiError(400, `${path}.transitType is invalid`);
      transitType = entry.transitType as TransitType;
    }
    const fields = validateFields(entry.fields, `${path}.fields`);
    assertFieldsFitStyle(fields, style, `${path}: `);
    return transitType ? { style, fields, transitType } : { style, fields };
  });
}

/**
 * Check resolved source images (slot names were checked when their refs were
 * resolved). The server never upscales: every source must cover the slot's
 * @3x render after center-cropping, or the rendition would come out soft.
 */
async function validateImages(
  images: Record<string, Buffer>,
  style: PassStyle
): Promise<void> {
  if (!images.icon) {
    throw new ApiError(400, 'images must include "icon" — Wallet rejects passes without one');
  }
  let total = 0;
  for (const [name, buffer] of Object.entries(images)) {
    if (buffer.length > MAX_IMAGE_BYTES) {
      throw new ApiError(400, `images.${name} exceeds ${MAX_IMAGE_MEGABYTES} MB`);
    }
    total += buffer.length;
    let size: { width: number; height: number };
    try {
      size = await probeImage(buffer);
    } catch (err) {
      throw new ApiError(
        400,
        `images.${name} could not be decoded (${err instanceof Error ? err.message : String(err)}) — send a PNG, JPEG, or WebP`
      );
    }
    const slot = slotSize(name.slice(name.lastIndexOf("/") + 1) as SlotName, style);
    const need = { width: slot.width * LARGEST_SCALE, height: slot.height * LARGEST_SCALE };
    const crop = centeredCrop(size, slot.width / slot.height);
    if (crop.width < need.width || crop.height < need.height) {
      throw new ApiError(
        400,
        `images.${name} is too small: a ${size.width}×${size.height} source center-crops to ` +
          `${crop.width}×${crop.height}, but the @3x render needs ${need.width}×${need.height} and the ` +
          "server never upscales — use a larger original"
      );
    }
  }
  if (total > MAX_TOTAL_IMAGE_BYTES) throw new ApiError(400, "Combined image size exceeds 24 MB");
}

// Apple does not document the message shape for PKBarcodeFormatEAN13, but the
// symbology itself is fixed: 12 data digits plus a check digit. Accept either
// length and verify the check digit when all 13 are given.
function isValidEan13Message(message: string): boolean {
  if (!/^\d{12,13}$/.test(message)) return false;
  if (message.length === 12) return true;
  const digits = [...message].map(Number);
  const sum = digits.slice(0, 12).reduce((total, digit, index) => total + digit * (index % 2 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === digits[12];
}

function validateCollections(spec: PassSpec): void {
  if (spec.barcodes !== undefined) {
    if (!Array.isArray(spec.barcodes) || spec.barcodes.length > 4) throw new ApiError(400, "barcodes must contain at most four entries");
    spec.barcodes.forEach((barcode, index) => {
      if (!isRecord(barcode) || !BARCODE_FORMATS.includes(barcode.format as BarcodeFormat)) throw new ApiError(400, `barcodes[${index}].format is invalid`);
      if (typeof barcode.message !== "string" || !barcode.message) throw new ApiError(400, `barcodes[${index}].message is required`);
      if (barcode.format === "PKBarcodeFormatEAN13" && !isValidEan13Message(barcode.message)) {
        throw new ApiError(400, `barcodes[${index}].message must be 12 digits, or 13 digits ending in a valid EAN-13 check digit`);
      }
      assertOptionalString(barcode.altText, `barcodes[${index}].altText`, 1_000);
      assertOptionalString(barcode.messageEncoding, `barcodes[${index}].messageEncoding`, 100);
    });
  }

  if (spec.locations !== undefined) {
    if (!Array.isArray(spec.locations) || spec.locations.length > 10) throw new ApiError(400, "locations must contain at most ten entries");
    spec.locations.forEach((location, index) => {
      if (!isRecord(location)) throw new ApiError(400, `locations[${index}] must be an object`);
      assertFiniteNumber(location.latitude, `locations[${index}].latitude`);
      assertFiniteNumber(location.longitude, `locations[${index}].longitude`);
      if (location.latitude < -90 || location.latitude > 90 || location.longitude < -180 || location.longitude > 180) throw new ApiError(400, `locations[${index}] coordinates are out of range`);
      if (location.altitude !== undefined) assertFiniteNumber(location.altitude, `locations[${index}].altitude`);
      assertOptionalString(location.relevantText, `locations[${index}].relevantText`, 1_000);
      // Wallet refuses the whole pass over a zero or negative distance.
      if (location.maxDistance !== undefined) {
        assertFiniteNumber(location.maxDistance, `locations[${index}].maxDistance`);
        if (location.maxDistance <= 0) throw new ApiError(400, `locations[${index}].maxDistance must be a number greater than 0`);
      }
    });
  }

  if (spec.beacons !== undefined) {
    if (!Array.isArray(spec.beacons) || spec.beacons.length > 10) throw new ApiError(400, "beacons must contain at most ten entries");
    spec.beacons.forEach((beacon, index) => {
      if (!isRecord(beacon) || typeof beacon.proximityUUID !== "string" || !beacon.proximityUUID) throw new ApiError(400, `beacons[${index}].proximityUUID is required`);
      for (const key of ["major", "minor"] as const) {
        const value = beacon[key];
        if (value !== undefined && (!Number.isInteger(value) || value < 0 || value > 65_535)) throw new ApiError(400, `beacons[${index}].${key} must be an integer from 0 to 65535`);
      }
      assertOptionalString(beacon.relevantText, `beacons[${index}].relevantText`, 1_000);
    });
  }

  if (spec.relevantDates !== undefined) {
    if (!Array.isArray(spec.relevantDates) || spec.relevantDates.length > 20) throw new ApiError(400, "relevantDates must contain at most twenty entries");
    spec.relevantDates.forEach((entry, index) => {
      if (!isRecord(entry)) throw new ApiError(400, `relevantDates[${index}] must be an object`);
      if ("date" in entry) assertDateString(entry.date, `relevantDates[${index}].date`);
      else {
        assertDateString(entry.startDate, `relevantDates[${index}].startDate`);
        assertDateString(entry.endDate, `relevantDates[${index}].endDate`);
      }
    });
  }
}

function validateAdvanced(spec: PassSpec): void {
  if (spec.expirationDate !== undefined) assertDateString(spec.expirationDate, "expirationDate");
  if (spec.relevantDate !== undefined) assertDateString(spec.relevantDate, "relevantDate");
  if (spec.transitType !== undefined && !TRANSIT_TYPES.includes(spec.transitType)) throw new ApiError(400, "transitType is invalid");
  if (spec.preferredStyleSchemes !== undefined) {
    if (!Array.isArray(spec.preferredStyleSchemes) || spec.preferredStyleSchemes.some((value) => !STYLE_SCHEMES.includes(value))) throw new ApiError(400, "preferredStyleSchemes contains an unsupported value");
    if (spec.style !== "eventTicket" && spec.style !== "boardingPass") throw new ApiError(400, "preferredStyleSchemes requires an event ticket or boarding pass");
  }
  if (spec.nfc !== undefined) {
    if (!isRecord(spec.nfc) || typeof spec.nfc.message !== "string" || !spec.nfc.message || typeof spec.nfc.encryptionPublicKey !== "string" || !spec.nfc.encryptionPublicKey) throw new ApiError(400, "nfc requires message and encryptionPublicKey");
  }
  if (spec.featuredActions !== undefined) {
    if (!Array.isArray(spec.featuredActions) || spec.featuredActions.length > 2) throw new ApiError(400, "featuredActions allows at most two entries");
    // Wallet ignores featured actions on these two layouts; reject instead of
    // signing a pass that silently drops them.
    if (spec.preferredStyleSchemes?.some((scheme) => scheme === "posterEventTicket" || scheme === "semanticBoardingPass")) {
      throw new ApiError(400, "featuredActions are not supported with posterEventTicket or semanticBoardingPass layouts");
    }
    spec.featuredActions.forEach((action, index) => {
      if (!isRecord(action)) throw new ApiError(400, `featuredActions[${index}] must be an object`);
      if (typeof action.identifier !== "string" || !action.identifier || action.identifier.length > 200) throw new ApiError(400, `featuredActions[${index}].identifier must be a string of at most 200 characters`);
      if (!FEATURED_ACTION_TYPES.includes(action.type as FeaturedActionType)) throw new ApiError(400, `featuredActions[${index}].type must be one of ${FEATURED_ACTION_TYPES.join(", ")}`);
      if (action.type === "place") {
        if (action.url !== undefined) throw new ApiError(400, `featuredActions[${index}].url is not allowed on a place action; use placeIdentifier`);
        if (typeof action.placeIdentifier !== "string" || !action.placeIdentifier || action.placeIdentifier.length > 200) throw new ApiError(400, `featuredActions[${index}].placeIdentifier must be a string of at most 200 characters`);
        return;
      }
      if (action.placeIdentifier !== undefined) throw new ApiError(400, `featuredActions[${index}].placeIdentifier is only allowed on a place action`);
      if (typeof action.url !== "string") throw new ApiError(400, `featuredActions[${index}].url must be a string`);
      let parsed: URL;
      try {
        parsed = new URL(action.url);
      } catch {
        throw new ApiError(400, `featuredActions[${index}].url must be an absolute URL`);
      }
      if (SCRIPT_SCHEMES.has(parsed.protocol)) throw new ApiError(400, `featuredActions[${index}].url must not use a script scheme`);
    });
  }
  if (spec.localizations !== undefined) {
    if (!Array.isArray(spec.localizations) || spec.localizations.length > 20) throw new ApiError(400, "localizations must contain at most twenty languages");
    const languages = new Set<string>();
    spec.localizations.forEach((localization, index) => {
      if (!isRecord(localization) || typeof localization.language !== "string" || !LANGUAGE.test(localization.language)) throw new ApiError(400, `localizations[${index}].language is invalid`);
      if (languages.has(localization.language)) throw new ApiError(400, `Duplicate localization language "${localization.language}"`);
      languages.add(localization.language);
      if (!isRecord(localization.translations)) throw new ApiError(400, `localizations[${index}].translations must be an object`);
      for (const [key, value] of Object.entries(localization.translations)) {
        if (!key || typeof value !== "string") throw new ApiError(400, `localizations[${index}] translations must map non-empty keys to strings`);
      }
    });
  }
  if (spec.personalization !== undefined) {
    const personalization = spec.personalization;
    if (!isRecord(personalization) || typeof personalization.description !== "string" || !personalization.description) throw new ApiError(400, "personalization.description is required");
    if (!Array.isArray(personalization.requiredPersonalizationFields) || personalization.requiredPersonalizationFields.some((field) => !PERSONALIZATION_FIELDS.includes(field))) throw new ApiError(400, "personalization.requiredPersonalizationFields is invalid");
    assertOptionalString(personalization.termsAndConditions, "personalization.termsAndConditions", 20_000);
    if (!spec.nfc) throw new ApiError(400, "personalization requires NFC details");
  }
  if (spec.upcomingPassInformation !== undefined) {
    if (spec.style !== "eventTicket" || !spec.preferredStyleSchemes?.includes("posterEventTicket")) throw new ApiError(400, "upcomingPassInformation requires the poster event-ticket style");
    if (!Array.isArray(spec.upcomingPassInformation) || spec.upcomingPassInformation.some((entry) => !isRecord(entry))) throw new ApiError(400, "upcomingPassInformation must be an array of objects");
  }
}

function validateModernStyleRequirements(
  spec: PassSpec,
  additionalStyles: ValidatedAdditionalStyle[],
  images: Record<string, Buffer>
): void {
  const semantics = isRecord(spec.options) && isRecord(spec.options.semantics)
    ? spec.options.semantics
    : {};

  // The poster face is drawn around full-bleed artwork. Wallet on iOS 27
  // picks the poster dictionary whether it is the primary style or an
  // additional one, so require the asset instead of signing a pass that
  // renders a bare color.
  const usesPosterGeneric =
    spec.style === "posterGeneric" ||
    additionalStyles.some((entry) => entry.style === "posterGeneric");
  if (usesPosterGeneric && !images.background) {
    throw new ApiError(400, "posterGeneric requires background artwork");
  }

  if (spec.preferredStyleSchemes?.includes("posterEventTicket")) {
    if (spec.style !== "eventTicket") {
      throw new ApiError(400, "posterEventTicket requires the eventTicket style");
    }
    if (!images.artwork) {
      throw new ApiError(400, "posterEventTicket requires artwork");
    }
    // Wallet logs `Failed to validate "posterEventTicket" scheme for pass: Pass
    // does not contain VAS or Barcode information.` and silently renders the
    // legacy layout when the pass has no entry credential.
    if (!spec.barcodes?.length && !spec.nfc) {
      throw new ApiError(
        400,
        "posterEventTicket requires a barcode or NFC — Wallet refuses the poster layout without an entry credential"
      );
    }
    assertSemanticKeys(
      semantics,
      ["eventName", "venueName", "venueRegionName", "venueRoom"],
      "posterEventTicket"
    );
    if (semantics.eventType === "PKEventTypeSports") {
      assertSemanticKeys(
        semantics,
        ["awayTeamAbbreviation", "homeTeamAbbreviation"],
        "sports posterEventTicket"
      );
    }
    if (
      semantics.eventType === "PKEventTypeLivePerformance" &&
      (!Array.isArray(semantics.performerNames) || semantics.performerNames.length === 0)
    ) {
      throw new ApiError(
        400,
        "live-performance posterEventTicket requires performerNames semantics"
      );
    }
  }

  if (spec.preferredStyleSchemes?.includes("semanticBoardingPass")) {
    if (spec.style !== "boardingPass" || spec.transitType !== "PKTransitTypeAir") {
      throw new ApiError(
        400,
        "semanticBoardingPass requires an airline boardingPass"
      );
    }
    assertSemanticKeys(
      semantics,
      [
        "airlineCode",
        "flightNumber",
        "departureAirportCode",
        "departureCityName",
        "departureLocationTimeZone",
        "destinationAirportCode",
        "destinationCityName",
        "destinationLocationTimeZone",
        "originalArrivalDate",
        "originalBoardingDate",
        "originalDepartureDate",
        "passengerName",
      ],
      "semanticBoardingPass"
    );
  }
}

function assertSemanticKeys(
  semantics: Record<string, unknown>,
  keys: string[],
  label: string
): void {
  const missing = keys.filter((key) => {
    const value = semantics[key];
    return value === undefined || value === null || value === "";
  });
  if (missing.length) {
    throw new ApiError(
      400,
      `${label} is missing required semantics: ${missing.join(", ")}`
    );
  }
}

// The option objects are spread verbatim into the signed pass.json, so every
// key here is one the operator's certificate will vouch for. Unknown keys are
// rejected: Wallet silently refuses to install a pass with malformed keys and
// the server would otherwise have no signal that it produced one.
type OptionRule =
  | { kind: "httpsUrl" }
  // App-launch URLs are usually custom schemes (myapp://...), so they only
  // need to be absolute and not a script scheme.
  | { kind: "launchUrl" }
  | { kind: "email" }
  | { kind: "phone" }
  | { kind: "boolean" }
  | { kind: "string"; max?: number }
  | { kind: "storeIds" }
  | { kind: "sharing" }
  | { kind: "boundedObject"; max: number };

const PASS_OPTION_RULES: Record<string, OptionRule> = {
  appLaunchURL: { kind: "launchUrl" },
  voided: { kind: "boolean" },
  userInfo: { kind: "boundedObject", max: 4_096 },
  sharingProhibited: { kind: "boolean" },
  sharing: { kind: "sharing" },
  groupingIdentifier: { kind: "string" },
  suppressStripShine: { kind: "boolean" },
  // Semantics stay unvalidated beyond shape and size: Apple's semantic-tag
  // vocabulary is large and versioned, and validateModernStyleRequirements
  // already asserts the keys the modern styles need.
  semantics: { kind: "boundedObject", max: 8_192 },
  webServiceURL: { kind: "httpsUrl" },
  associatedStoreIdentifiers: { kind: "storeIds" },
  authenticationToken: { kind: "string" },
};

const EVENT_TICKET_OPTION_RULES: Record<string, OptionRule> = {
  bagPolicyURL: { kind: "httpsUrl" },
  orderFoodURL: { kind: "httpsUrl" },
  parkingInformationURL: { kind: "httpsUrl" },
  directionsInformationURL: { kind: "httpsUrl" },
  purchaseParkingURL: { kind: "httpsUrl" },
  merchandiseURL: { kind: "httpsUrl" },
  transitInformationURL: { kind: "httpsUrl" },
  accessibilityURL: { kind: "httpsUrl" },
  addOnURL: { kind: "httpsUrl" },
  contactVenueEmail: { kind: "email" },
  contactVenuePhoneNumber: { kind: "phone" },
  contactVenueWebsite: { kind: "httpsUrl" },
  transferURL: { kind: "httpsUrl" },
  sellURL: { kind: "httpsUrl" },
  suppressHeaderDarkening: { kind: "boolean" },
  useAutomaticColors: { kind: "boolean" },
  auxiliaryStoreIdentifiers: { kind: "storeIds" },
  eventLogoText: { kind: "string", max: 200 },
};

const POSTER_GENERIC_OPTION_RULES: Record<string, OptionRule> = {
  suppressHeaderDarkening: { kind: "boolean" },
};

const BOARDING_PASS_OPTION_RULES: Record<string, OptionRule> = {
  changeSeatURL: { kind: "httpsUrl" },
  entertainmentURL: { kind: "httpsUrl" },
  purchaseAdditionalBaggageURL: { kind: "httpsUrl" },
  purchaseLoungeAccessURL: { kind: "httpsUrl" },
  purchaseWifiURL: { kind: "httpsUrl" },
  upgradeURL: { kind: "httpsUrl" },
  managementURL: { kind: "httpsUrl" },
  registerServiceAnimalURL: { kind: "httpsUrl" },
  reportLostBagURL: { kind: "httpsUrl" },
  requestWheelchairURL: { kind: "httpsUrl" },
  trackBagsURL: { kind: "httpsUrl" },
  transitProviderEmail: { kind: "email" },
  transitProviderPhoneNumber: { kind: "phone" },
  transitProviderWebsiteURL: { kind: "httpsUrl" },
  businessChatIdentifier: { kind: "string", max: 200 },
};

const SHARING_METHODS: SharingMethod[] = [
  "PKPassSharingMethodPass",
  "PKPassSharingMethodURL",
  "PKPassSharingMethodDisabled",
];

const SCRIPT_SCHEMES = new Set(["javascript:", "data:", "vbscript:"]);

function sharingError(value: unknown, path: string): string | null {
  if (!isRecord(value)) return `${path} must be an object`;
  for (const key of Object.keys(value)) {
    if (!["method", "url", "text"].includes(key)) {
      return `${path}.${key} is not a recognized key`;
    }
  }
  if (!SHARING_METHODS.includes(value.method as SharingMethod)) {
    return `${path}.method must be one of ${SHARING_METHODS.join(", ")}`;
  }
  // Wallet reads url and text for the URL method alone; reject them elsewhere
  // instead of signing a pass that silently shares something else.
  if (value.method !== "PKPassSharingMethodURL") {
    return value.url === undefined && value.text === undefined
      ? null
      : `${path}.url and ${path}.text require the PKPassSharingMethodURL method`;
  }
  return (
    optionRuleError(value.url, `${path}.url`, { kind: "httpsUrl" }) ??
    (value.text === undefined
      ? null
      : optionRuleError(value.text, `${path}.text`, { kind: "string", max: 1_000 }))
  );
}

function optionRuleError(
  value: unknown,
  path: string,
  rule: OptionRule
): string | null {
  switch (rule.kind) {
    case "httpsUrl": {
      if (typeof value !== "string") return `${path} must be a string`;
      let parsed: URL;
      try {
        parsed = new URL(value);
      } catch {
        return `${path} must be an absolute URL`;
      }
      if (parsed.protocol !== "https:") return `${path} must use https`;
      return null;
    }
    case "launchUrl": {
      if (typeof value !== "string") return `${path} must be a string`;
      let parsed: URL;
      try {
        parsed = new URL(value);
      } catch {
        return `${path} must be an absolute URL`;
      }
      if (SCRIPT_SCHEMES.has(parsed.protocol)) {
        return `${path} must not use a script scheme`;
      }
      return null;
    }
    case "email":
      if (
        typeof value !== "string" ||
        !value.includes("@") ||
        /\s/.test(value)
      ) {
        return `${path} must be an email address`;
      }
      return null;
    case "phone":
      if (typeof value !== "string" || !value.trim()) {
        return `${path} must be a non-empty string`;
      }
      return null;
    case "boolean":
      if (typeof value !== "boolean") return `${path} must be a boolean`;
      return null;
    case "string": {
      // passkit-generator rejects empty strings and then drops pass.json
      // silently, which surfaces later as a misleading build error.
      const max = rule.max ?? 2_000;
      if (typeof value !== "string" || value.length === 0 || value.length > max) {
        return `${path} must be a non-empty string of at most ${max} characters`;
      }
      return null;
    }
    case "storeIds":
      if (
        !Array.isArray(value) ||
        value.some((entry) => !Number.isInteger(entry) || entry <= 0)
      ) {
        return `${path} must be an array of positive integers`;
      }
      return null;
    case "sharing":
      return sharingError(value, path);
    case "boundedObject":
      if (!isRecord(value)) return `${path} must be an object`;
      if (JSON.stringify(value).length > rule.max) {
        return `${path} must serialize to at most ${rule.max} characters`;
      }
      return null;
  }
}

function validateOptionObject(
  value: unknown,
  path: string,
  rules: Record<string, OptionRule>
): void {
  if (value === undefined) return;
  if (!isRecord(value)) throw new ApiError(400, `${path} must be an object`);
  for (const [key, entry] of Object.entries(value)) {
    if (entry === undefined) continue;
    const rule = rules[key];
    if (!rule) {
      throw new ApiError(400, `${path}.${key} is not a recognized key`);
    }
    const error = optionRuleError(entry, `${path}.${key}`, rule);
    if (error) throw new ApiError(400, error);
  }
}

export interface ValidatedSpec {
  spec: PassSpec;
  fields: Partial<Record<FieldCategory, PassField[]>>;
  additionalStyles: ValidatedAdditionalStyle[];
  /** Decodable source image per slot path, exactly as resolved. */
  images: Record<string, Buffer>;
}

/**
 * Validate a spec against its already-resolved source images. `spec.images`
 * holds refs (see imageSources.ts) and is not read here.
 */
export async function validateSpec(
  body: unknown,
  images: Record<string, Buffer>
): Promise<ValidatedSpec> {
  if (!isRecord(body)) throw new ApiError(400, "Request body must be a JSON object");
  const spec = body as unknown as PassSpec;
  if (!STYLES.includes(spec.style)) throw new ApiError(400, `style must be one of ${STYLES.join(", ")}`);
  if (typeof spec.description !== "string" || !spec.description.trim()) throw new ApiError(400, "description is required");
  if (spec.description.length > 200) throw new ApiError(400, "description must be 200 characters or fewer");
  if (spec.updatable !== undefined && typeof spec.updatable !== "boolean") throw new ApiError(400, "updatable must be a boolean");
  for (const key of ["serialNumber", "organizationName", "logoText"] as const) assertOptionalString(spec[key], key, 200);

  if (spec.colors !== undefined) {
    if (!isRecord(spec.colors)) throw new ApiError(400, "colors must be an object");
    for (const key of ["backgroundColor", "foregroundColor", "labelColor", "stripColor", "footerBackgroundColor"] as const) {
      const value = spec.colors[key];
      if (value !== undefined) {
        if (typeof value !== "string") throw new ApiError(400, `colors.${key} must be a string`);
        toRgbString(value);
      }
    }
  }

  validateCollections(spec);
  validateAdvanced(spec);
  validateOptionObject(spec.options, "options", PASS_OPTION_RULES);
  validateOptionObject(
    spec.eventTicketOptions,
    "eventTicketOptions",
    EVENT_TICKET_OPTION_RULES
  );
  validateOptionObject(
    spec.boardingPassOptions,
    "boardingPassOptions",
    BOARDING_PASS_OPTION_RULES
  );
  validateOptionObject(
    spec.posterGenericOptions,
    "posterGenericOptions",
    POSTER_GENERIC_OPTION_RULES
  );
  const fields = validateFields(spec.fields);
  assertFieldsFitStyle(fields, spec.style);
  const additionalStyles = validateAdditionalStyles(spec);
  await validateImages(images, spec.style);
  validateModernStyleRequirements(spec, additionalStyles, images);
  if (spec.personalization && !images.personalizationLogo) {
    throw new ApiError(400, "personalization requires personalizationLogo artwork");
  }
  return { spec, fields, additionalStyles, images };
}
