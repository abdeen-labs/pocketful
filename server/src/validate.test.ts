import assert from "node:assert/strict";
import { test } from "node:test";
import { SOURCE_PNG, solidPng, validate } from "./testSupport";
import { ApiError } from "./validate";

const icon = () => SOURCE_PNG;

function validSpec(): Record<string, unknown> {
  return {
    style: "generic",
    description: "Test pass",
    images: { icon: icon() },
  };
}

async function rejects(spec: unknown, status: number, messageFragment: string): Promise<void> {
  try {
    await validate(spec);
    assert.fail(`expected validateSpec to throw for: ${messageFragment}`);
  } catch (err) {
    assert.ok(err instanceof ApiError, `expected ApiError, got ${String(err)}`);
    assert.equal(err.status, status);
    assert.match(err.message, new RegExp(messageFragment, "i"));
  }
}

// The smallest valid spec per style. server/src/updatable.ts re-runs
// validateSpec on the stored spec whenever a device refreshes a pass, so a
// rule that starts rejecting one of these stops those passes from updating.
const STYLES = ["generic", "storeCard", "coupon", "eventTicket", "boardingPass"] as const;
for (const style of STYLES) {
  test(`accepts a minimal ${style} spec`, async () => {
    const result = await validate({ ...validSpec(), style });
    assert.equal(result.spec.style, style);
    assert.ok(result.images.icon instanceof Buffer);
  });
}

// 12 digits (Wallet derives the check digit) and 13 (already appended) are
// both structurally valid EAN-13 messages; the validator must take either.
for (const message of ["200000000000", "2000000000008"] as const) {
  test(`accepts an EAN-13 barcode with a ${message.length}-digit message`, async () => {
    await validate({
      ...validSpec(),
      barcodes: [{ format: "PKBarcodeFormatEAN13", message }],
    });
  });
}

// posterGeneric is deliberately absent from the STYLES loop above: it is the
// one style with a hard image requirement (background), so its baseline lives
// here instead.
test("accepts a minimal posterGeneric spec with background art and a footer field", async () => {
  const result = await validate({
    ...validSpec(),
    style: "posterGeneric",
    images: { icon: icon(), background: icon() },
    fields: { footer: [{ key: "membership", value: "Family Pass" }] },
  });
  assert.equal(result.spec.style, "posterGeneric");
  assert.equal(result.fields.footer?.length, 1);
  assert.ok(result.images.background instanceof Buffer);
});

test("accepts two featured actions on a store card", async () => {
  await validate({
    ...validSpec(),
    style: "storeCard",
    featuredActions: [
      { identifier: "benefits", type: "membershipBenefits", url: "https://example.com/benefits" },
      { identifier: "shop", type: "shop", url: "https://example.com/shop" },
    ],
  });
});

test("accepts a place featured action carrying a placeIdentifier", async () => {
  await validate({
    ...validSpec(),
    style: "storeCard",
    featuredActions: [
      { identifier: "directions", type: "place", placeIdentifier: "I0000000000000000" },
      { identifier: "shop", type: "shop", url: "https://example.com/shop" },
    ],
  });
});

test("accepts the baseline valid spec and returns its parts", async () => {
  const result = await validate(validSpec());
  assert.equal(result.spec.description, "Test pass");
  assert.deepEqual(result.fields, {});
  assert.deepEqual(Object.keys(result.images), ["icon"]);
});

// All three colour forms are valid; this pins the wider contract.
const COLOR_FORMS = ["#abc", "#aabbcc", "rgb(1, 2, 3)"] as const;
for (const color of COLOR_FORMS) {
  test(`accepts backgroundColor in the ${color} form`, async () => {
    await validate({ ...validSpec(), colors: { backgroundColor: color } });
  });
}

test("accepts a localized slot and keeps the source bytes as sent", async () => {
  const result = await validate({
    ...validSpec(),
    images: { icon: icon(), "de.lproj/logo": icon() },
  });
  assert.deepEqual(Object.keys(result.images), ["icon", "de.lproj/logo"]);
  assert.ok(result.images["de.lproj/logo"].equals(SOURCE_PNG));
});

test("assigns default keys to fields that omit one", async () => {
  const result = await validate({
    ...validSpec(),
    fields: { primary: [{ value: "hello" }] },
  });
  assert.equal(result.fields.primary?.[0].key, "primary-1");
});

interface Rejection {
  name: string;
  spec: unknown;
  status: number;
  fragment: string;
}

const field = (value: unknown) => ({ value });

const REJECTIONS: Rejection[] = [
  {
    name: "non-object body",
    spec: null,
    status: 400,
    fragment: "must be a JSON object",
  },
  {
    name: "array body",
    spec: [validSpec()],
    status: 400,
    fragment: "must be a JSON object",
  },
  {
    name: "unknown style",
    spec: { ...validSpec(), style: "membership" },
    status: 400,
    fragment: "style must be one of",
  },
  {
    name: "missing description",
    spec: { ...validSpec(), description: undefined },
    status: 400,
    fragment: "description is required",
  },
  {
    name: "blank description",
    spec: { ...validSpec(), description: "   " },
    status: 400,
    fragment: "description is required",
  },
  {
    name: "description over 200 characters",
    spec: { ...validSpec(), description: "x".repeat(201) },
    status: 400,
    fragment: "200 characters or fewer",
  },
  {
    name: "non-boolean updatable",
    spec: { ...validSpec(), updatable: "yes" },
    status: 400,
    fragment: "updatable must be a boolean",
  },
  {
    name: "serialNumber over 200 characters",
    spec: { ...validSpec(), serialNumber: "x".repeat(201) },
    status: 400,
    fragment: "at most 200 characters",
  },
  {
    name: "organizationName over 200 characters",
    spec: { ...validSpec(), organizationName: "x".repeat(201) },
    status: 400,
    fragment: "at most 200 characters",
  },
  {
    name: "logoText over 200 characters",
    spec: { ...validSpec(), logoText: "x".repeat(201) },
    status: 400,
    fragment: "at most 200 characters",
  },
  {
    name: "unknown field category",
    spec: { ...validSpec(), fields: { bonus: [field("x")] } },
    status: 400,
    fragment: "Unknown field category",
  },
  {
    name: "11 fields in a non-back category",
    spec: {
      ...validSpec(),
      fields: { primary: Array.from({ length: 11 }, (_, i) => field(`v${i}`)) },
    },
    status: 400,
    fragment: "at most 10 fields",
  },
  {
    name: "21 fields in back",
    spec: {
      ...validSpec(),
      fields: { back: Array.from({ length: 21 }, (_, i) => field(`v${i}`)) },
    },
    status: 400,
    fragment: "at most 20 fields",
  },
  {
    name: "field with an empty-string value",
    spec: { ...validSpec(), fields: { primary: [field("")] } },
    status: 400,
    fragment: "must be text or a finite number",
  },
  {
    name: "field with a non-finite number value",
    spec: { ...validSpec(), fields: { primary: [field(Infinity)] } },
    status: 400,
    fragment: "must be text or a finite number",
  },
  {
    name: "field label over 500 characters",
    spec: {
      ...validSpec(),
      fields: { primary: [{ value: "v", label: "x".repeat(501) }] },
    },
    status: 400,
    fragment: "at most 500 characters",
  },
  {
    name: "five barcodes",
    spec: {
      ...validSpec(),
      barcodes: Array.from({ length: 5 }, () => ({
        format: "PKBarcodeFormatQR",
        message: "m",
      })),
    },
    status: 400,
    fragment: "at most four",
  },
  {
    name: "unknown barcode format",
    spec: {
      ...validSpec(),
      barcodes: [{ format: "PKBarcodeFormatUPC", message: "m" }],
    },
    status: 400,
    fragment: "format is invalid",
  },
  {
    name: "barcode with an empty message",
    spec: {
      ...validSpec(),
      barcodes: [{ format: "PKBarcodeFormatQR", message: "" }],
    },
    status: 400,
    fragment: "message is required",
  },
  {
    name: "EAN-13 barcode with a non-numeric message",
    spec: {
      ...validSpec(),
      barcodes: [{ format: "PKBarcodeFormatEAN13", message: "ABC023378260" }],
    },
    status: 400,
    fragment: "EAN-13 check digit",
  },
  {
    name: "EAN-13 barcode with a wrong check digit",
    spec: {
      ...validSpec(),
      barcodes: [{ format: "PKBarcodeFormatEAN13", message: "2000000000001" }],
    },
    status: 400,
    fragment: "EAN-13 check digit",
  },
  {
    name: "posterGeneric without background artwork",
    spec: {
      ...validSpec(),
      style: "posterGeneric",
    },
    status: 400,
    fragment: "background artwork",
  },
  {
    name: "footer fields on a non-poster style",
    spec: {
      ...validSpec(),
      fields: { footer: [{ key: "membership", value: "Family Pass" }] },
    },
    status: 400,
    fragment: "footer fields require the posterGeneric style",
  },
  {
    name: "two footer fields",
    spec: {
      ...validSpec(),
      style: "posterGeneric",
      images: { icon: icon(), background: icon() },
      fields: {
        footer: [
          { key: "one", value: "First" },
          { key: "two", value: "Second" },
        ],
      },
    },
    status: 400,
    fragment: "at most one",
  },
  {
    name: "three featured actions",
    spec: {
      ...validSpec(),
      featuredActions: [
        { identifier: "a", type: "shop", url: "https://example.com/a" },
        { identifier: "b", type: "order", url: "https://example.com/b" },
        { identifier: "c", type: "call", url: "tel:+18005551212" },
      ],
    },
    status: 400,
    fragment: "at most two",
  },
  {
    name: "featured action with an unknown type",
    spec: {
      ...validSpec(),
      featuredActions: [
        { identifier: "a", type: "teleport", url: "https://example.com" },
      ],
    },
    status: 400,
    fragment: "type must be one of",
  },
  {
    name: "featured action with a script-scheme url",
    spec: {
      ...validSpec(),
      featuredActions: [
        { identifier: "a", type: "shop", url: "javascript:alert(1)" },
      ],
    },
    status: 400,
    fragment: "script scheme",
  },
  {
    name: "place featured action with a url",
    spec: {
      ...validSpec(),
      featuredActions: [
        { identifier: "a", type: "place", url: "https://maps.apple.com/?q=example" },
      ],
    },
    status: 400,
    fragment: "use placeIdentifier",
  },
  {
    name: "place featured action without a placeIdentifier",
    spec: {
      ...validSpec(),
      featuredActions: [{ identifier: "a", type: "place" }],
    },
    status: 400,
    fragment: "placeIdentifier must be a string",
  },
  {
    name: "non-place featured action with a placeIdentifier",
    spec: {
      ...validSpec(),
      featuredActions: [
        { identifier: "a", type: "shop", url: "https://example.com", placeIdentifier: "I0000000000000000" },
      ],
    },
    status: 400,
    fragment: "only allowed on a place action",
  },
  {
    name: "featured actions combined with the posterEventTicket scheme",
    spec: {
      ...validSpec(),
      style: "eventTicket",
      preferredStyleSchemes: ["posterEventTicket", "eventTicket"],
      featuredActions: [
        { identifier: "a", type: "viewSchedule", url: "https://example.com" },
      ],
    },
    status: 400,
    fragment: "not supported with posterEventTicket",
  },
  {
    name: "21 localizations",
    spec: {
      ...validSpec(),
      localizations: Array.from({ length: 21 }, (_, i) => ({
        language: `a${String.fromCharCode(97 + i)}`,
        translations: {},
      })),
    },
    status: 400,
    fragment: "at most twenty",
  },
  {
    name: "duplicate localization languages",
    spec: {
      ...validSpec(),
      localizations: [
        { language: "en", translations: { hello: "Hello" } },
        { language: "en", translations: { hello: "Howdy" } },
      ],
    },
    status: 400,
    fragment: "Duplicate localization language",
  },
  {
    name: "invalid language tag",
    spec: {
      ...validSpec(),
      localizations: [{ language: "not a language tag", translations: {} }],
    },
    status: 400,
    fragment: "language is invalid",
  },
  {
    name: "nfc missing encryptionPublicKey",
    spec: { ...validSpec(), nfc: { message: "m" } },
    status: 400,
    fragment: "nfc requires message and encryptionPublicKey",
  },
  {
    name: "personalization without nfc",
    spec: {
      ...validSpec(),
      personalization: {
        description: "Join our program",
        requiredPersonalizationFields: ["PKPassPersonalizationFieldName"],
      },
    },
    status: 400,
    fragment: "requires NFC",
  },
  {
    name: "personalization without personalizationLogo artwork",
    spec: {
      ...validSpec(),
      nfc: { message: "m", encryptionPublicKey: "key" },
      personalization: {
        description: "Join our program",
        requiredPersonalizationFields: ["PKPassPersonalizationFieldName"],
      },
    },
    status: 400,
    fragment: "requires personalizationLogo artwork",
  },
  {
    name: "upcomingPassInformation without the poster event-ticket style",
    spec: { ...validSpec(), upcomingPassInformation: [{}] },
    status: 400,
    fragment: "requires the poster event-ticket style",
  },
  {
    name: "additionalInfo fields on a non-eventTicket style",
    spec: { ...validSpec(), fields: { additionalInfo: [field("x")] } },
    status: 400,
    fragment: "additionalInfo fields require the eventTicket style",
  },
  {
    name: "an icon whose bytes are not an image",
    spec: { ...validSpec(), images: { icon: Buffer.from("not a png at all") } },
    status: 400,
    fragment: "could not be decoded",
  },
  {
    name: "images without an icon",
    spec: { ...validSpec(), images: { logo: icon() } },
    status: 400,
    fragment: "must include \"icon\"",
  },
  {
    name: "an image whose bytes are not an image",
    spec: { ...validSpec(), images: { icon: icon(), logo: Buffer.from("plain text") } },
    status: 400,
    fragment: "images.logo could not be decoded",
  },
  {
    name: "an icon smaller than its @3x render",
    spec: { ...validSpec(), images: { icon: solidPng(86, 86) } },
    status: 400,
    fragment: "images.icon is too small: a 86×86 source center-crops to 86×86, but the @3x render needs 87×87",
  },
  {
    name: "artwork whose center crop falls short of the @3x render",
    // Tall enough, but 1000 wide crops to 1000×1251 against the 1074×1344 render.
    spec: { ...validSpec(), images: { icon: icon(), artwork: solidPng(1000, 3000) } },
    status: 400,
    fragment: "images.artwork is too small.*1000×1251.*needs 1074×1344.*never upscales",
  },
  {
    name: "an empty option string, which passkit-generator would drop pass.json over",
    spec: { ...validSpec(), style: "eventTicket", eventTicketOptions: { eventLogoText: "" } },
    status: 400,
    fragment: "eventTicketOptions.eventLogoText must be a non-empty string",
  },
];

for (const { name, spec, status, fragment } of REJECTIONS) {
  test(`rejects ${name}`, async () => {
    await rejects(spec, status, fragment);
  });
}

// Verified on-device (iOS 27, Console.app `passd`): Wallet refuses the poster
// scheme without an entry credential — "Pass does not contain VAS or Barcode
// information." — and silently renders the legacy layout instead.
function posterSpec(): Record<string, unknown> {
  return {
    ...validSpec(),
    style: "eventTicket",
    preferredStyleSchemes: ["posterEventTicket", "eventTicket"],
    images: { icon: icon(), artwork: icon() },
    barcodes: [{ format: "PKBarcodeFormatQR", message: "SEAT-104-B-12" }],
    options: {
      semantics: {
        eventType: "PKEventTypeLivePerformance",
        performerNames: ["Nova Vale"],
        eventName: "Midnight Live",
        venueName: "The Grand Hall",
        venueRegionName: "New York",
        venueRoom: "Main Arena",
      },
    },
  };
}

test("accepts a poster event ticket with a barcode entry credential", async () => {
  const result = await validate(posterSpec());
  assert.ok(result.images.artwork instanceof Buffer);
});

test("rejects a poster event ticket with neither barcode nor NFC", async () => {
  const spec = posterSpec();
  delete spec.barcodes;
  await rejects(spec, 400, "requires a barcode or NFC");
});

// The option objects are validated against allowlists built from types.ts.
// The maximal fixtures below populate every allowlisted key, so these passing
// proves the allowlists cannot reject a payload that only uses documented keys.

const MAXIMAL_PASS_OPTIONS = {
  appLaunchURL: "pocketful://open/pass",
  voided: true,
  userInfo: { orderId: "A-1042", tier: "gold" },
  sharingProhibited: true,
  sharing: {
    method: "PKPassSharingMethodURL",
    url: "https://example.test/join",
    text: "Join me",
  },
  groupingIdentifier: "group-1",
  suppressStripShine: true,
  semantics: { eventName: "Test Event", venueName: "Test Hall" },
  webServiceURL: "https://passes.example.test",
  associatedStoreIdentifiers: [123456789],
  authenticationToken: "0123456789abcdef",
};

const MAXIMAL_EVENT_OPTIONS = {
  bagPolicyURL: "https://example.test/bags",
  orderFoodURL: "https://example.test/food",
  parkingInformationURL: "https://example.test/parking",
  directionsInformationURL: "https://maps.apple.com/?q=Test+Hall",
  purchaseParkingURL: "https://example.test/parking/buy",
  merchandiseURL: "https://example.test/merch",
  transitInformationURL: "https://example.test/transit",
  accessibilityURL: "https://example.test/accessibility",
  addOnURL: "https://example.test/addons",
  contactVenueEmail: "venue@example.test",
  contactVenuePhoneNumber: "+1 212 555 0144",
  contactVenueWebsite: "https://example.test",
  transferURL: "https://example.test/transfer",
  sellURL: "https://example.test/sell",
  suppressHeaderDarkening: true,
  useAutomaticColors: true,
  auxiliaryStoreIdentifiers: [987654321],
  eventLogoText: "TEST EVENT",
};

const MAXIMAL_BOARDING_OPTIONS = {
  changeSeatURL: "https://example.test/seat",
  entertainmentURL: "https://example.test/entertainment",
  purchaseAdditionalBaggageURL: "https://example.test/bags",
  purchaseLoungeAccessURL: "https://example.test/lounge",
  purchaseWifiURL: "https://example.test/wifi",
  upgradeURL: "https://example.test/upgrade",
  managementURL: "https://example.test/manage",
  registerServiceAnimalURL: "https://example.test/service-animal",
  reportLostBagURL: "https://example.test/lost-bag",
  requestWheelchairURL: "https://example.test/wheelchair",
  trackBagsURL: "https://example.test/track-bags",
  transitProviderEmail: "support@example.test",
  transitProviderPhoneNumber: "+1 800 555 0208",
  transitProviderWebsiteURL: "https://example.test",
  businessChatIdentifier: "urn:biz:00000000-0000-0000-0000-000000000000",
};

test("accepts every allowlisted options key at once", async () => {
  await validate({ ...validSpec(), options: MAXIMAL_PASS_OPTIONS });
});

test("accepts every allowlisted eventTicketOptions key at once", async () => {
  await validate({
    ...validSpec(),
    style: "eventTicket",
    eventTicketOptions: MAXIMAL_EVENT_OPTIONS,
  });
});

test("accepts every allowlisted boardingPassOptions key at once", async () => {
  await validate({
    ...validSpec(),
    style: "boardingPass",
    boardingPassOptions: MAXIMAL_BOARDING_OPTIONS,
  });
});

const OPTION_REJECTIONS: { name: string; spec: unknown; fragment: string }[] = [
  {
    name: "an unrecognized options key",
    spec: { ...validSpec(), options: { frobnicate: true } },
    fragment: "options.frobnicate is not a recognized key",
  },
  {
    name: "an http URL where https is required",
    spec: { ...validSpec(), options: { webServiceURL: "http://example.test" } },
    fragment: "options.webServiceURL must use https",
  },
  {
    name: "a javascript appLaunchURL",
    spec: { ...validSpec(), options: { appLaunchURL: "javascript:alert(1)" } },
    fragment: "options.appLaunchURL must not use a script scheme",
  },
  {
    name: "a relative event URL",
    spec: {
      ...validSpec(),
      style: "eventTicket",
      eventTicketOptions: { merchandiseURL: "/merch" },
    },
    fragment: "eventTicketOptions.merchandiseURL must be an absolute URL",
  },
  {
    name: "a maxDistance outside a location, where Wallet ignores it",
    spec: { ...validSpec(), options: { maxDistance: 50 } },
    fragment: "options.maxDistance is not a recognized key",
  },
  {
    name: "a location maxDistance of zero",
    spec: { ...validSpec(), locations: [{ latitude: 40.7, longitude: -74, maxDistance: 0 }] },
    fragment: "locations\\[0\\].maxDistance must be a number greater than 0",
  },
  {
    name: "a non-numeric location maxDistance",
    spec: { ...validSpec(), locations: [{ latitude: 40.7, longitude: -74, maxDistance: "50" }] },
    fragment: "locations\\[0\\].maxDistance must be",
  },
  {
    name: "an unknown sharing method",
    spec: { ...validSpec(), options: { sharing: { method: "link" } } },
    fragment: "options.sharing.method must be one of",
  },
  {
    name: "an unrecognized sharing key",
    spec: { ...validSpec(), options: { sharing: { method: "PKPassSharingMethodPass", title: "x" } } },
    fragment: "options.sharing.title is not a recognized key",
  },
  {
    name: "URL sharing without a url",
    spec: { ...validSpec(), options: { sharing: { method: "PKPassSharingMethodURL" } } },
    fragment: "options.sharing.url must be a string",
  },
  {
    name: "URL sharing over http",
    spec: {
      ...validSpec(),
      options: { sharing: { method: "PKPassSharingMethodURL", url: "http://example.test" } },
    },
    fragment: "options.sharing.url must use https",
  },
  {
    name: "a sharing url on a method that ignores it",
    spec: {
      ...validSpec(),
      options: { sharing: { method: "PKPassSharingMethodDisabled", url: "https://example.test" } },
    },
    fragment: "require the PKPassSharingMethodURL method",
  },
  {
    name: "a non-array associatedStoreIdentifiers",
    spec: { ...validSpec(), options: { associatedStoreIdentifiers: "123" } },
    fragment: "options.associatedStoreIdentifiers must be an array of positive integers",
  },
  {
    name: "an oversized userInfo",
    spec: { ...validSpec(), options: { userInfo: { blob: "x".repeat(5_000) } } },
    fragment: "options.userInfo must serialize to at most 4096 characters",
  },
  {
    name: "a non-boolean voided",
    spec: { ...validSpec(), options: { voided: "yes" } },
    fragment: "options.voided must be a boolean",
  },
  {
    name: "a whitespace-carrying venue email",
    spec: {
      ...validSpec(),
      style: "eventTicket",
      eventTicketOptions: { contactVenueEmail: "not an email" },
    },
    fragment: "eventTicketOptions.contactVenueEmail must be an email address",
  },
];

for (const { name, spec, fragment } of OPTION_REJECTIONS) {
  test(`rejects ${name}`, async () => {
    await rejects(spec, 400, fragment);
  });
}

// Additional styles: extra style dictionaries so a posterGeneric pass stays
// installable on iOS 26 and earlier. Each entry validates like the top-level
// fields but against its own style.
test("accepts additional styles alongside a posterGeneric pass", async () => {
  const result = await validate({
    ...validSpec(),
    style: "posterGeneric",
    images: { icon: icon(), background: icon() },
    fields: { footer: [{ value: "Family Pass" }] },
    additionalStyles: [
      { style: "storeCard", fields: { primary: [{ value: "Jane" }], back: [{ key: "terms", value: "Members only" }] } },
      { style: "boardingPass", transitType: "PKTransitTypeAir" },
    ],
  });
  assert.equal(result.additionalStyles.length, 2);
  assert.equal(result.additionalStyles[0].style, "storeCard");
  assert.equal(result.additionalStyles[0].fields.primary?.[0].key, "primary-1");
  assert.equal(result.additionalStyles[0].fields.back?.[0].key, "terms");
  assert.equal(result.additionalStyles[1].transitType, "PKTransitTypeAir");
});

test("accepts a posterGeneric additional style when background artwork is present", async () => {
  const result = await validate({
    ...validSpec(),
    style: "storeCard",
    images: { icon: icon(), background: icon() },
    additionalStyles: [{ style: "posterGeneric", fields: { footer: [{ value: "Gold" }] } }],
  });
  assert.equal(result.additionalStyles[0].fields.footer?.length, 1);
});

test("returns no additional styles when the spec omits them", async () => {
  assert.deepEqual((await validate(validSpec())).additionalStyles, []);
});

const ADDITIONAL_STYLE_REJECTIONS: { name: string; spec: unknown; fragment: string }[] = [
  {
    name: "a non-array additionalStyles",
    spec: { ...validSpec(), additionalStyles: { style: "storeCard" } },
    fragment: "additionalStyles must be an array",
  },
  {
    name: "a non-object additional style entry",
    spec: { ...validSpec(), additionalStyles: ["storeCard"] },
    fragment: "additionalStyles\\[0\\] must be an object",
  },
  {
    name: "an unknown additional style",
    spec: { ...validSpec(), additionalStyles: [{ style: "membership" }] },
    fragment: "additionalStyles\\[0\\].style must be one of",
  },
  {
    name: "an additional style that duplicates the pass style",
    spec: { ...validSpec(), additionalStyles: [{ style: "generic" }] },
    fragment: "duplicates the pass style \"generic\"",
  },
  {
    name: "the same additional style twice",
    spec: { ...validSpec(), additionalStyles: [{ style: "coupon" }, { style: "coupon" }] },
    fragment: "additionalStyles\\[1\\].style \"coupon\" appears more than once",
  },
  {
    name: "footer fields on a non-posterGeneric additional style",
    spec: { ...validSpec(), additionalStyles: [{ style: "coupon", fields: { footer: [field("x")] } }] },
    fragment: "additionalStyles\\[0\\]: footer fields require the posterGeneric style",
  },
  {
    name: "additionalInfo fields on a non-eventTicket additional style",
    spec: { ...validSpec(), additionalStyles: [{ style: "coupon", fields: { additionalInfo: [field("x")] } }] },
    fragment: "additionalStyles\\[0\\]: additionalInfo fields require the eventTicket style",
  },
  {
    name: "two footer fields on a posterGeneric additional style",
    spec: {
      ...validSpec(),
      images: { icon: icon(), background: icon() },
      additionalStyles: [{ style: "posterGeneric", fields: { footer: [field("a"), field("b")] } }],
    },
    fragment: "single footer field",
  },
  {
    name: "a posterGeneric additional style without background artwork",
    spec: { ...validSpec(), additionalStyles: [{ style: "posterGeneric" }] },
    fragment: "posterGeneric requires background artwork",
  },
  {
    name: "a transitType on a non-boardingPass additional style",
    spec: { ...validSpec(), additionalStyles: [{ style: "coupon", transitType: "PKTransitTypeAir" }] },
    fragment: "additionalStyles\\[0\\].transitType only applies to the boardingPass style",
  },
  {
    name: "an invalid transitType on a boardingPass additional style",
    spec: { ...validSpec(), additionalStyles: [{ style: "boardingPass", transitType: "PKTransitTypeRocket" }] },
    fragment: "additionalStyles\\[0\\].transitType is invalid",
  },
  {
    name: "a malformed field inside an additional style",
    spec: { ...validSpec(), additionalStyles: [{ style: "coupon", fields: { primary: [field("")] } }] },
    fragment: "additionalStyles\\[0\\].fields.primary\\[0\\].value must be text or a finite number",
  },
];

for (const { name, spec, fragment } of ADDITIONAL_STYLE_REJECTIONS) {
  test(`rejects ${name}`, async () => {
    await rejects(spec, 400, fragment);
  });
}
