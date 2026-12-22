export const TERMS_VERSION = '2026-12-22-v1';

export type TermsSection = { title: string; paragraphs: string[] };

export const TERMS_DOCUMENT = {
  version: TERMS_VERSION,
  effectiveDate: 'December 22, 2026',
  title: 'CodeClub Arena & Zemen Labs — Terms of Service, Partner Data Sharing & Event Sponsor Agreement',
  intro:
    'Please read these Terms of Service, Partner Data Sharing Agreement, and Event Sponsor Terms ("Agreement") carefully before registering for or using CodeClub Arena (the "Platform", operated through our Telegram Bot, Mini App, QR Pass System, and Web Services). By checking the acceptance box and submitting your registration, you create a legally binding agreement with CodeClub Arena ("we", "us", "our"), our Technical & Operational Partners ("Partners"), and our Event Sponsors ("Sponsors"). If you do not agree to every section below, including the Terms and Agreements of our Partners and Sponsors, do not register or use the Platform.',
  sections: [
    {
      title: '1. Acceptance of Terms & Binding Multi-Party Agreement',
      paragraphs: [
        'By registering an account, accessing the Mini App, participating in quizzes or club events, or using your personal Club QR Pass, you acknowledge that you have read, understood, and unconditionally agreed to be bound by this Agreement in full.',
        'IMPORTANT — ACCEPTANCE OF PARTNER & SPONSOR TERMS: You expressly understand and agree that consenting to this Agreement also constitutes your simultaneous review, acceptance, and agreement to the respective Terms of Service, User Agreements, Event Rules, and Privacy Policies of our authorized Partners and Event Sponsors. Where a Partner or Event Sponsor provides infrastructure, verification, analytics, prizes, or event hosting, their applicable terms govern your participation alongside this Agreement.',
      ],
    },
    {
      title: '2. Information You Submit & Account Registration',
      paragraphs: [
        'During registration and ongoing use of the Platform, you voluntarily input and submit personal and profile data, including your full name, Ethiopian Calendar batch year, gender selection, Telegram numeric user ID, Telegram username, privacy preferences, quiz submissions, XP/badge progression, friend connections, event puzzle progress, and your unique Club QR Pass token ("User-Inputted Data").',
        'You represent and warrant that all User-Inputted Data you provide is truthful, accurate, and belongs solely to you. Misrepresenting your identity, batch year, gender, or creating duplicate or automated accounts is strictly prohibited and may result in immediate account termination.',
      ],
    },
    {
      title: '3. Sharing of User-Inputted Data with Partners (Platform Integrity & Smooth Experience)',
      paragraphs: [
        'To ensure a smooth, reliable, secure, and fully working user experience, as well as to maintain the technical, educational, and operational integrity of the Platform, you expressly authorize and consent to our sharing, transmitting, storing, and processing of your User-Inputted Data with our trusted Technical, Infrastructure, Security, and Club Operations Partners.',
        'Partners may use shared User-Inputted Data to: (a) host, scale, back up, and deliver bot, Mini App, and web services; (b) authenticate Telegram identities, prevent fraud, detect automated/cheating activity, and protect account integrity; (c) issue, validate, and verify Club QR Passes at physical and virtual check-ins; and (d) evaluate curriculum progress, feature reliability, and community engagement metrics.',
        'By agreeing to these Terms, you confirm that you accept and agree to be bound by the applicable Terms of Service and Data Processing Agreements of these Partners as necessary to deliver the full working experience.',
      ],
    },
    {
      title: '4. Event Sponsors, Subscriber Visibility & Sponsor Terms',
      paragraphs: [
        'CodeClub Arena hosts hackathons, coding hunts, workshops, competitions, and community events supported by official Event Sponsors ("Sponsors"). To enable event coordination, attendance verification, prize distribution, mentorship, recruiting, and sponsorship fulfillment, you explicitly acknowledge and agree that Event Sponsors have visibility into and access to our subscribers and registered event participants.',
        'Specifically, Event Sponsors may view and receive subscriber records and User-Inputted Data—including your registered name, batch year, Telegram username (when applicable), membership/verification status, badge tier, XP standing, and event participation or check-in status via your Club QR Pass.',
        'SIMULTANEOUS ACCEPTANCE OF SPONSOR TERMS: By accepting this Agreement, you also agree to comply with and be bound by the official Event Terms, Code of Conduct, Eligibility Rules, and Privacy Notices of the respective Event Sponsors for any event or sponsored activity in which you participate or subscribe.',
      ],
    },
    {
      title: '5. Club QR Pass & In-Person Verification',
      paragraphs: [
        'Upon completing registration, the Platform assigns you a unique personal Club QR Pass containing a cryptographic verification token. You are responsible for keeping your QR token confidential except when presenting it to authorized club admins, Partners, or Event Sponsors for check-in or badge verification.',
        'Admins and authorized event personnel may scan your QR Pass via our web validator to verify your active registration, batch, and badge status. Badges at Platinum tier and above require in-person verification.',
      ],
    },
    {
      title: '6. Community Privacy Rules & Same-Gender Visibility',
      paragraphs: [
        'Within student-facing features (such as leaderboards, peer suggestions, friend requests, and the Hidden Person Event Game), visibility between students is segmented by your selected gender according to club community policy. You agree to respect the privacy and boundaries of all fellow members and never attempt to bypass visibility filters or scrape member records.',
        'Note that administrative staff, authorized Partners, and Event Sponsors operate under administrative and sponsorship access scopes rather than student-to-student visibility filters.',
      ],
    },
    {
      title: '7. Acceptable Use, Academic Integrity & Fair Play',
      paragraphs: [
        'You agree not to use bots, scripts, automated answer solvers, multi-account farming, credential sharing, brute-force attacks, or reverse-engineering against the Platform, its APIs, or its QR validation systems.',
        'We reserve the right to flag, audit, downgrade XP, revoke badges, suspend, or permanently ban any account suspected of cheating, harassing members, abusing event systems, or violating Partner or Event Sponsor terms.',
      ],
    },
    {
      title: '8. Data Security, Retention & User Rights',
      paragraphs: [
        'We apply industry-standard technical safeguards—including HMAC-signed Telegram authentication, single-use admin tokens, encrypted HTTPS transport, CSRF origin checks, and role-based access controls—to protect your data. However, no internet service is 100% immune to risk, and you use the Platform at your own discretion.',
        'Your User-Inputted Data is retained for as long as your club membership remains active or as required by club operations, Partners, and Event Sponsors for event records and integrity audits. You may request account deactivation or data review by contacting club administrators directly.',
      ],
    },
    {
      title: '9. Disclaimers & Limitation of Liability',
      paragraphs: [
        'The Platform, quizzes, event games, and QR services are provided on an "AS IS" and "AS AVAILABLE" basis without warranties of any kind, whether express or implied, including uninterrupted availability, error-free operation, or fitness for a particular purpose.',
        'To the maximum extent permitted by applicable law, CodeClub Arena, its student organizers, Partners, and Event Sponsors shall not be liable for any indirect, incidental, consequential, or special damages arising from your use of the Platform, event participation, or third-party Partner/Sponsor interactions.',
      ],
    },
    {
      title: '10. Modifications to This Agreement & Governing Contact',
      paragraphs: [
        'We may update these Terms, the list of operational Partners, or Event Sponsor arrangements from time to time. Material updates will be reflected by an updated version date on this page and inside the Bot/Mini App. Continued use of the Platform after updates constitutes acceptance of the revised Terms.',
        'If you have questions regarding this Agreement, data sharing with Partners, or Event Sponsor terms, contact the CodeClub Arena organizing team via the official club Telegram channels.',
      ],
    },
  ] satisfies TermsSection[],
};
