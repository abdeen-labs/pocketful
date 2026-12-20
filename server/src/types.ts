// The pass spec accepted by POST /api/passes and the MCP create_pass tool.

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonObject | JsonValue[];
export interface JsonObject {
  [key: string]: JsonValue;
}

export type PassStyle =
  | "generic"
  | "storeCard"
  | "coupon"
  | "eventTicket"
  | "boardingPass"
  // iOS 27+; earlier systems cannot install a pass whose only style key is
  // posterGeneric. Pair it with an `additionalStyles` entry they understand.
  | "posterGeneric";

export type BarcodeFormat =
  | "PKBarcodeFormatQR"
  | "PKBarcodeFormatPDF417"
  | "PKBarcodeFormatAztec"
  | "PKBarcodeFormatCode128"
  // iOS 27+; earlier systems render no barcode unless a legacy format follows
  // in the barcodes array.
  | "PKBarcodeFormatEAN13"
  | "PKBarcodeFormatCode39"
  | "PKBarcodeFormatCodabar"
  | "PKBarcodeFormatI2of5";

export type TransitType =
  | "PKTransitTypeAir"
  | "PKTransitTypeBoat"
  | "PKTransitTypeBus"
  | "PKTransitTypeTrain"
  | "PKTransitTypeGeneric";

export type FieldCategory =
  | "header"
  | "primary"
  | "secondary"
  | "auxiliary"
  | "back"
  | "additionalInfo"
  /** posterGeneric only; Wallet renders a single footer field. */
  | "footer";

export type FieldValue = string | number;
export type TextAlignment =
  | "PKTextAlignmentLeft"
  | "PKTextAlignmentCenter"
  | "PKTextAlignmentRight"
  | "PKTextAlignmentNatural";
export type DateStyle =
  | "PKDateStyleNone"
  | "PKDateStyleShort"
  | "PKDateStyleMedium"
  | "PKDateStyleLong"
  | "PKDateStyleFull";
export type NumberStyle =
  | "PKNumberStyleDecimal"
  | "PKNumberStylePercent"
  | "PKNumberStyleScientific"
  | "PKNumberStyleSpellOut";
export type DataDetectorType =
  | "PKDataDetectorTypePhoneNumber"
  | "PKDataDetectorTypeLink"
  | "PKDataDetectorTypeAddress"
  | "PKDataDetectorTypeCalendarEvent";

export interface PassField {
  key: string;
  label?: string;
  value: FieldValue;
  attributedValue?: FieldValue;
  changeMessage?: string;
  dataDetectorTypes?: DataDetectorType[];
  textAlignment?: TextAlignment;
  semantics?: JsonObject;
  dateStyle?: DateStyle;
  ignoresTimeZone?: boolean;
  isRelative?: boolean;
  timeStyle?: DateStyle;
  currencyCode?: string;
  numberStyle?: NumberStyle;
  /** Only valid for event-ticket auxiliary fields. */
  row?: 0 | 1;
}

export interface BarcodeSpec {
  format: BarcodeFormat;
  message: string;
  altText?: string;
  messageEncoding?: string;
}

export interface LocationSpec {
  latitude: number;
  longitude: number;
  altitude?: number;
  relevantText?: string;
  /**
   * Meters within which the pass counts as nearby. Only narrows the style's
   * default radius (1500 m for eventTicket and boardingPass, 100 m otherwise).
   * Wallet reads it per location and ignores it at the pass root.
   */
  maxDistance?: number;
}

export interface BeaconSpec {
  proximityUUID: string;
  major?: number;
  minor?: number;
  relevantText?: string;
}

export type RelevantDateSpec =
  | { date: string }
  | { startDate: string; endDate: string };

export interface NFCSpec {
  message: string;
  encryptionPublicKey: string;
  requiresAuthentication?: boolean;
}

export type PersonalizationField =
  | "PKPassPersonalizationFieldName"
  | "PKPassPersonalizationFieldPostalCode"
  | "PKPassPersonalizationFieldEmailAddress"
  | "PKPassPersonalizationFieldPhoneNumber";

export interface PersonalizationSpec {
  description: string;
  requiredPersonalizationFields: PersonalizationField[];
  termsAndConditions?: string;
}

export interface LocalizationSpec {
  language: string;
  translations: Record<string, string>;
}

export type PreferredStyleScheme =
  | "posterEventTicket"
  | "eventTicket"
  | "boardingPass"
  | "semanticBoardingPass";

export type SharingMethod =
  | "PKPassSharingMethodPass"
  | "PKPassSharingMethodURL"
  | "PKPassSharingMethodDisabled";

/**
 * What the pass's Share button does: share the pass file, share a link
 * instead, or disappear. Undocumented by Apple; url and text belong to
 * PKPassSharingMethodURL, which requires url.
 */
export interface PassSharing {
  method: SharingMethod;
  url?: string;
  /** Shared ahead of url; third-party share targets usually drop it. */
  text?: string;
}

export interface PassOptions {
  appLaunchURL?: string;
  voided?: boolean;
  userInfo?: JsonObject;
  /** Wins over `sharing` when true. */
  sharingProhibited?: boolean;
  sharing?: PassSharing;
  groupingIdentifier?: string;
  suppressStripShine?: boolean;
  semantics?: JsonObject;
  webServiceURL?: string;
  associatedStoreIdentifiers?: number[];
  authenticationToken?: string;
}

export interface EventTicketOptions {
  bagPolicyURL?: string;
  orderFoodURL?: string;
  parkingInformationURL?: string;
  directionsInformationURL?: string;
  purchaseParkingURL?: string;
  merchandiseURL?: string;
  transitInformationURL?: string;
  accessibilityURL?: string;
  addOnURL?: string;
  contactVenueEmail?: string;
  contactVenuePhoneNumber?: string;
  contactVenueWebsite?: string;
  transferURL?: string;
  sellURL?: string;
  suppressHeaderDarkening?: boolean;
  useAutomaticColors?: boolean;
  auxiliaryStoreIdentifiers?: number[];
  eventLogoText?: string;
}

/**
 * iOS 27 featured actions — up to two tappable actions rendered beneath the
 * pass. Valid on every layout except posterEventTicket and semanticBoardingPass.
 */
export type FeaturedActionType =
  | "viewSchedule"
  | "watchTrailer"
  | "listenToMusic"
  | "call"
  | "place"
  | "addToBalance"
  | "order"
  | "shop"
  | "membershipBenefits"
  | "bookAppointment"
  | "bookCar"
  | "bookFlight"
  | "bookStay"
  | "viewOffersRewards";

export interface PlaceFeaturedAction {
  identifier: string;
  type: "place";
  /** Apple Maps place identifier; a place action carries this instead of a url. */
  placeIdentifier: string;
}

export interface URLFeaturedAction {
  identifier: string;
  type: Exclude<FeaturedActionType, "place">;
  url: string;
}

export type FeaturedAction = PlaceFeaturedAction | URLFeaturedAction;

export interface PosterGenericOptions {
  /** Removes the automatic darkening gradient behind the header. */
  suppressHeaderDarkening?: boolean;
}

/**
 * A further style dictionary emitted next to `style`. Wallet renders the
 * newest style it understands, so a posterGeneric pass can carry a generic or
 * storeCard dictionary for iOS 26 and earlier. Each style owns its own
 * fields; keys only need to be unique within one style.
 */
export interface AdditionalStyle {
  style: PassStyle;
  fields?: Partial<Record<FieldCategory, PassField[]>>;
  /** boardingPass only; defaults to PKTransitTypeGeneric. */
  transitType?: TransitType;
}

export interface BoardingPassOptions {
  changeSeatURL?: string;
  entertainmentURL?: string;
  purchaseAdditionalBaggageURL?: string;
  purchaseLoungeAccessURL?: string;
  purchaseWifiURL?: string;
  upgradeURL?: string;
  managementURL?: string;
  registerServiceAnimalURL?: string;
  reportLostBagURL?: string;
  requestWheelchairURL?: string;
  trackBagsURL?: string;
  transitProviderEmail?: string;
  transitProviderPhoneNumber?: string;
  transitProviderWebsiteURL?: string;
  /** Messages for Business identifier; adds a Message quick action. */
  businessChatIdentifier?: string;
}

export interface PassSpec {
  style: PassStyle;
  description: string;
  /**
   * When true, the server keeps the spec, stamps webServiceURL and a
   * per-pass authenticationToken into the pass, and serves OTA updates
   * for it via the Apple Wallet web service protocol.
   */
  updatable?: boolean;
  serialNumber?: string;
  organizationName?: string;
  logoText?: string;
  colors?: {
    backgroundColor?: string;
    foregroundColor?: string;
    labelColor?: string;
    stripColor?: string;
    footerBackgroundColor?: string;
  };
  options?: PassOptions;
  eventTicketOptions?: EventTicketOptions;
  boardingPassOptions?: BoardingPassOptions;
  posterGenericOptions?: PosterGenericOptions;
  /** iOS 27+; at most two, ignored by older systems. */
  featuredActions?: FeaturedAction[];
  fields?: Partial<Record<FieldCategory, PassField[]>>;
  /** iOS 27+; extra style dictionaries, each distinct from `style` and from each other. */
  additionalStyles?: AdditionalStyle[];
  barcodes?: BarcodeSpec[];
  transitType?: TransitType;
  preferredStyleSchemes?: PreferredStyleScheme[];
  expirationDate?: string;
  /** Deprecated by Apple, retained because passkit-generator still exposes it. */
  relevantDate?: string;
  relevantDates?: RelevantDateSpec[];
  locations?: LocationSpec[];
  beacons?: BeaconSpec[];
  nfc?: NFCSpec;
  localizations?: LocalizationSpec[];
  personalization?: PersonalizationSpec;
  /** iOS 26 poster-event entries; validated by passkit-generator. */
  upcomingPassInformation?: JsonObject[];
  /**
   * One source image ref per artwork slot (icon, logo, strip, ...), optionally
   * inside an xx.lproj folder: an https:// URL the server downloads or an
   * upload:<id> ref. The server crops each to the slot's aspect and emits the
   * 1x/2x/3x PNGs itself. On update, null removes a stored slot.
   */
  images?: Record<string, string | null>;
}
