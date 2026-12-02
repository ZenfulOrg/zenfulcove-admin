// ─── Default Automation Config ──────────────────────────────────────────────
// This file is the SEED for Upstash KV on first run.
// After that, all values are read/written from KV via the dashboard.
// To change defaults for a fresh deploy, edit here.
//
// ALL configurable IDs and values live in this single file.
// ────────────────────────────────────────────────────────────────────────────

export const automationConfig = {
  sendgrid: {
    fromEmail: "contact@zenfulcove.com",
    fromName: "Zenfulcove Glamping",
    sendgridContactListId: "65075b7e-7fd3-4357-9953-6ff3ce2ff59b", // "Lodgify Booked Guests" — shared by all automations
    // Numeric Advanced Suppression Manager group for promotional emails.
    // Transactional waiver/access-code messages intentionally do not use it.
    marketingUnsubscribeGroupId: "",
  },
  vacancyEmails: {
    enabled: true,
    windows: [
      {
        daysBeforeCheckin: 7,
        templateId: "d-REPLACE_ME_7DAY", // SendGrid dynamic template for 7-day promo
        expiresDaysBeforeCheckin: 1,
        expiresAtLocalTime: "11:59 PM",
        expirationTimezone: "America/Chicago",
      },
      {
        daysBeforeCheckin: 4,
        templateId: "d-REPLACE_ME_4DAY", // SendGrid dynamic template for 4-day promo
        expiresDaysBeforeCheckin: 1,
        expiresAtLocalTime: "11:59 PM",
        expirationTimezone: "America/Chicago",
      },
    ],
  },
  waiverReminders: {
    enabled: true,
    propertyIds: [], // Lodgify property IDs to restrict to (e.g. Zenfulcove Glamping only). Empty = all properties.
    formSource: "internal", // "internal" posts Lodgify messages with the internal form link. "jotform" sends legacy SendGrid templates.
    localFormSlug: "welcome-to-zenfulcove", // Internal Zenfulcove Glamping form slug. Used only when formSource is "internal".
    jotformFormId: "251834442091050", // Legacy Jotform waiver form ID fallback during migration.
    emails: [
      // Legacy Jotform uses templateId. Internal form mode uses the Lodgify subject/message fields.
      { daysBeforeCheckin: 2, templateId: "d-REPLACE_ME_JOTFORM_2DAY", subjectTemplate: "Reservation form needed for {{propertyDisplayName}}", messageTemplate: "", label: "Reminder 1" },
      { daysBeforeCheckin: 1, templateId: "d-REPLACE_ME_JOTFORM_1DAY", subjectTemplate: "Reservation form needed for {{propertyDisplayName}}", messageTemplate: "", label: "Reminder 2" },
      { daysBeforeCheckin: 0, templateId: "d-REPLACE_ME_JOTFORM_0DAY", subjectTemplate: "Reservation form needed for {{propertyDisplayName}}", messageTemplate: "", label: "Reminder 3" },
    ],
  },
  accessCodeRelease: {
    enabled: false,
    waiverLodgifyScheduleVersion: 2,
    accessCodeUnitsVersion: 2, // 2 = Desert Rose on a Jervis smart lock (see lib/kv.js migration).
    deliveryChannel: "lodgify",
    releaseHourCentral: 15,
    releaseMinuteCentral: 0,
    releaseDaysBeforeCheckin: 1, // 1 = day before arrival.
    immediateReleaseDaysBeforeCheckin: 1, // Today releases immediately. Tomorrow releases immediately after the 3 PM release threshold.
    dayOfCodeReleaseHourCentral: 11,
    dayOfCodeReleaseMinuteCentral: 0,
    delayedAccessCodePropertyNames: ["Doodle House"], // Static lockbox-code units. Desert Rose moved to a Jervis smart lock in Nov 2026.
    delayedAccessCodePropertyIds: [],
    sendgridTemplateId: "", // Legacy only. Access-code delivery now posts to Lodgify booking messages.
    missingFormTemplateId: "", // Legacy only. Missing-form delivery now posts to Lodgify booking messages.
    accessCodeSubjectTemplate: "Access Code for {{propertyDisplayName}}",
    checkinInfoSubjectTemplate: "Check-in information for {{propertyDisplayName}}",
    codeOnlySubjectTemplate: "Access code for {{propertyDisplayName}}",
    missingFormSubjectTemplate: "Reservation form needed for {{propertyDisplayName}}",
    accessCodeMessageTemplate: "",
    checkinInfoMessageTemplate: "",
    codeOnlyMessageTemplate:
      "Greetings {{GuestFirstName}},\n\nYour access code for {{propertyDisplayName}} is {{KeyCode}}.\n\nThis code will only work during your reservation time.",
    missingFormMessageTemplate: "",
    lodgifyMessageType: "Owner",
    lodgifySendNotification: true,
    lodgifyPlainTextSources: ["BookingCom"], // Source keys that should avoid Lodgify HTML formatting.
    lodgifyMaskedLinkSources: [], // Source keys that should receive readable, non-clickable URLs.
    lodgifyEmailFallbackSources: ["GlampingHub", "Glamping Hub"], // Source keys that need a SendGrid backup; Lodgify is still used when a thread exists.
    lodgifyRouteRequiredSources: ["AirbnbIntegration", "Airbnb", "BookingCom"], // Verify Lodgify API posts route to the channel thread; otherwise use email fallback.
    localFormSlug: "welcome-to-zenfulcove",
    jotformFormId: "251834442091050", // fallback while historical Jotform forms are still active
    propertyIds: [],
    includeCancelledBookings: false,
    propertyCodes: {},
    jervisApiBaseUrl: "https://www.jervis.systems/api/v1",
    jervisAccountUuid: "6a08e49c-a62d-53e0-bba5-20121b2456e4",
    jervisPropertyIds: {},
    jervisAccessStartTime: "15:00:00",
    jervisAccessEndTime: "11:00:00",
    accessWindowOverrides: [
      // Men's retreat, Nov 4–8 2026: codes work from 11 AM so guests can enter
      // early when cleaning allows; messages still say the standard 3 PM check-in.
      { checkinDate: "2026-11-04", accessStartTime: "11:00:00" },
    ],
    propertyMessageData: {
      "Sky Castle": {
        displayName: "SKY CASTLE",
        directionsName: "SKY CASTLE",
        address: "103 potato smith rd, unit c, elgin texas 78621",
        googleMapsAddress: "103 potato smith rd, unit c, elgin texas 78621",
        googleMapsUrl: "https://maps.app.goo.gl/QowaHLFH3anBavuv6?g_st=ic",
        parkingInstructions:
          "Parking - please park in front of your unit on the white gravel driveway.",
        wifiName: "SKYCASTLE",
        wifiPassword: "Iamgrateful!",
        dedicatedKayakText:
          "There is one Dedicated Kayak for Sky Castle guests exclusive enjoyment and located hanging up on a rack on the side of the pond close to the house, it is labeled with the words, Sky Castle. The kayak lock code is 1010.",
        amenitiesText:
          "If you have any questions, please let me know. I have left a journal in the unit as a gift to you. There is a gas grill on the deck for grilling, an outdoor soaking tub, private beach access, and 1 kayak for your enjoyment.",
      },
    },
    jervisAccessCodeApiUrl: "",
  },
  popupFollowups: {
    enabled: false,
    channelMode: "email",
    sendgridContactListId: "44b5b3f5-d03d-4552-997f-8715a906d5b8",
    excludeBookedGuests: true,
    // Blank falls back to sendgrid.sendgridContactListId (Lodgify Booked Guests).
    bookedGuestsListId: "",
    popupTriggeredFieldId: "popup_triggered_at",
    popupSentTemplatesFieldId: "popup_sent_templates",
    popupSentSmsFieldId: "popup_sent_sms",
    // Must match SENDGRID_POPUP_SMS_CONSENT_FIELD_ID in zenfulcove-site.
    // Real-contact SMS is fail-closed until this field is configured and says yes.
    popupSmsConsentFieldId: "",
    testDestinations: {
      email: "",
      sms: "",
    },
    emails: [
      { daysAfterTrigger: 2, templateId: "", label: "Follow-up (2 days after)" },
      { daysAfterTrigger: 3, templateId: "", label: "Follow-up (3 days after)" },
      { daysAfterTrigger: 6, templateId: "", label: "Follow-up (6 days after)" },
    ],
    sms: [
      { daysAfterTrigger: 2, messageKey: "sms_day_2", label: "SMS (2 days after)", messageBody: "", enabled: true },
      { daysAfterTrigger: 3, messageKey: "sms_day_3", label: "SMS (3 days after)", messageBody: "", enabled: true },
      { daysAfterTrigger: 6, messageKey: "sms_day_6", label: "SMS (6 days after)", messageBody: "", enabled: true },
    ],
  },
  eventPopupSalesmateSms: {
    enabled: false,
    syncToSalesmate: true,
    sendgridContactListId: "dc7aeb0a-c70c-4c6e-a1cd-b0c8c2b93cb8",
    triggerDateFieldId: "",
    twilioFromNumber: "",
    salesmateLeadSource: "Website",
    salesmateTags: ["admin portal", "event popup"],
    testDestinations: {
      sms: "",
    },
    sms: [
      {
        id: "event_popup_sms_day_0",
        daysAfterTrigger: 0,
        messageBody: "",
        enabled: true,
      },
    ],
  },
  jotformClientSync: {
    enabled: false,
    sendgridContactListId: "e46aa43e-3f91-4965-8bbb-fcae8f9c3124",
    jotformFormIds: ["251834442091050"],
  },
  localFormClientSync: {
    enabled: false,
    sendgridContactListId: "e46aa43e-3f91-4965-8bbb-fcae8f9c3124",
    formSlugs: ["welcome-to-zenfulcove"],
    onlyUnsynced: false,
  },
  jotformLocalFormImport: {
    enabled: false,
    mappings: [
      {
        jotformFormId: "251834442091050",
        localFormSlug: "welcome-to-zenfulcove",
      },
    ],
    limit: 1000,
  },
  lodgifyClientSync: {
    enabled: false,
    sendgridContactListId: "e46aa43e-3f91-4965-8bbb-fcae8f9c3124",
    stayDateLookbackDays: 30,
    stayDateLookaheadDays: 365,
    includeCancelledBookings: true,
  },
  // Always-on daily sweep that mirrors a SINGLE master SendGrid list into
  // Salesmate. For each contact in `sourceListId`, tags are derived from every
  // *other* SendGrid list the contact also belongs to (using SendGrid's
  // `list_ids` field on each contact), so a single Salesmate write per contact
  // captures every form they came from. Re-syncs only when the derived tag set
  // changes for that contact.
  salesmateFormSync: {
    enabled: true,
    leadSource: "Website",
    // The master list (default = "All Clients"). Every contact in this list is
    // mirrored into Salesmate.
    sourceListId: "e46aa43e-3f91-4965-8bbb-fcae8f9c3124",
  },
  // Real-time email alert when an inbound SMS is received at any Twilio
  // number. Fires from the Twilio inbound webhook, so latency is whatever
  // SendGrid takes (typically <1s). Recipients can be one or many.
  messageNotifications: {
    enabled: true,
    recipients: ["contact@zenfulcove.com"],
    subjectPrefix: "[Zenfulcove Glamping SMS]",
    // Base URL of the admin dashboard. Used to deep-link the alert email
    // straight to the messages tab + thread. Falls back to
    // NEXT_PUBLIC_DASHBOARD_URL env var if blank.
    dashboardUrl: "",
  },
  spaSettings: {
    // Master weekly window Zenfulcove accepts in-cabin massage bookings.
    // Bookable times = this range ∩ each therapist's own hours, minus their
    // calendar's busy blocks. Anything outside this is never offered.
    masterHours: {
      "0": [["09:00", "20:00"]],
      "1": [["09:00", "20:00"]],
      "2": [["09:00", "20:00"]],
      "3": [["09:00", "20:00"]],
      "4": [["09:00", "20:00"]],
      "5": [["09:00", "20:00"]],
      "6": [["09:00", "20:00"]],
    },
  },
  customerPortal: {
    navigation: {
      rentals: true,
      messages: false,
      availability: true,
      packages: true,
      spa: false,
      timing: true,
      forms: true,
      terms: true,
    },
    myStaySections: {
      thingsToDoInElgin: {
        enabled: true,
        eyebrow: "Local Guide",
        title: "Things To Do In Elgin",
        body: "Explore Elgin dining, shopping, parks, events, arts, and history during your stay.",
        linkLabel: "Visit Guide",
        linkUrl: "https://www.elgintexas.gov/1251/Visit-Elgin",
      },
      elginSpotlight: {
        enabled: true,
        eyebrow: "Around Town",
        title: "Elgin Spotlight",
        body: "Start with historic downtown for local food, shops, art, and small-town stops close to Zenfulcove.",
        linkLabel: "Explore",
        linkUrl: "https://www.elgintexas.gov/196/Explore-Elgin",
      },
    },
  },
  eventPortal: {
    enabled: true,
    waiverFormSlug: "welcome-to-zenfulcove",
    events: [],
  },
  // Extend-stay offers: one private message on the first evening of a stay,
  // for guests who booked on zenfulcove.com only (never Airbnb/OTA guests).
  // Offers an extra night in the same unit (no turnover, bigger discount) and,
  // when it fits, the same night in a different unit (new experience).
  // See lib/extend-stay.js. Public prices are never changed.
  extendStayOffers: {
    enabled: false,
    // "preview" builds and stores offers but sends nothing. "live" sends.
    mode: "preview",
    sendHourCentral: 19,
    // Share of eligible stays that get no offer, to measure real lift.
    holdoutPercent: 10,
    // Nights that can be discounted (0 = Sunday ... 6 = Saturday).
    discountNights: [0, 1, 2, 3, 4],
    // Fri/Sat may still be offered, at full price, when open.
    offerFullPriceWeekends: true,
    // Inclusive YYYY-MM-DD ranges that never get a discount.
    blackoutRanges: [
      { start: "2026-12-24", end: "2027-01-01" },
      { start: "2027-12-24", end: "2028-01-01" },
    ],
    // Hotel taxes on the room only, same as the website (cleaning is never charged
    // on these offers). Shown to the guest line by line.
    taxes: [
      { label: "Texas state hotel tax", percent: 6 },
      { label: "Bastrop County hotel tax", percent: 7 },
    ],
    taxPercent: 13, // total of the lines above (fallback for older saved offers)
    sameUnit: { enabled: true, discountPercent: 25 },
    otherUnit: {
      enabled: true,
      discountPercent: 10,
      // Without a cleaning cost for the unit, a move is never discounted more than this.
      maxDiscountWithoutCleaningCost: 10,
      // Pick the move unit by fit (right size, signature stay, lake vs forest);
      // after this many delivered move offers, real yes-rates × profit take over.
      learnAfterOffers: 30,
    },
    channels: {
      lodgifyMessage: true,
      // Texts only go to guests on the "Text Club" opt-in list.
      smsToOptedIn: true,
    },
    // Keyed by Lodgify property ID. minNightly = the public PriceLabs minimum (info);
    // floorPrice = lowest private offer price. Weeknights already sit at the public
    // minimum, so the private floor has to be lower for a discount to exist at all.
    // cleaningCost = the guest cleaning fee (cleaners are salaried, but a move is extra
    // work, so a move must still clear floorPrice + this fee).
    units: {
      "608952": { name: "The Fairy House", roomTypeId: 675799, sleeps: 6, minNightly: 250, floorPrice: 190, cleaningCost: 90, replyWord: "FAIRY", setting: "lake", signature: 3, pitch: "two storybook domes with a sauna on the water" },
      "608953": { name: "The Desert Rose", roomTypeId: 675800, sleeps: 3, minNightly: 180, floorPrice: 135, cleaningCost: 60, replyWord: "ROSE", setting: "forest", signature: 1, pitch: "our forest dome with a reading loft" },
      "608954": { name: "The Sky Castle", roomTypeId: 675801, sleeps: 6, minNightly: 250, floorPrice: 190, cleaningCost: 90, replyWord: "CASTLE", setting: "lake", signature: 3, pitch: "rooftop mini golf and a curved-glass dome" },
      "608955": { name: "The Bird House", roomTypeId: 675802, sleeps: 8, minNightly: 250, floorPrice: 190, cleaningCost: 125, replyWord: "BIRD", setting: "forest", signature: 0, pitch: "our big double dome with a sauna" },
      "754651": { name: "The Doodle House", roomTypeId: 821780, sleeps: 3, minNightly: 160, floorPrice: 120, cleaningCost: 40, replyWord: "DOODLE", setting: "lake", signature: 2, pitch: "a lakefront tiny home drawn like a living sketch" },
    },
  },
};
