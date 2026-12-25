/**
 * Synthetic assessment campaigns, for the Module 6 deliverable: an agent that
 * investigates why campaign completion rates dropped.
 *
 * A campaign invites a client's people to take one assessment within a window.
 * Every name and number is made up, and the data has known causes planted in
 * it, so we can check whether the agent finds them.
 *
 * Lumen Freight (C-01): four quarterly campaigns. Q1 to Q3 complete at about
 * 78%; Q4 drops to about 50%. Planted causes of the drop:
 *   1. Shorter window: Q4 closed after 14 days instead of 28. In earlier
 *      campaigns about a quarter of completions came after day 14; in Q4 those
 *      people expired, many of them part-way through.
 *   2. Reminders bounced: Q4 reminders came from a new external sender, and
 *      Operations' site mailboxes rejected them. Operations, which relied on
 *      reminders, fell much further than other departments.
 * Red herring: Sales has the lowest completion rate in Q4, but it has been
 * that low in every campaign, so it is not a cause of the drop.
 *
 * Harbor & Pine Foods (C-02): four campaigns at a steady rate (no drop).
 * Corvid Health Partners (C-03): no campaigns.
 *
 * These tables are kept out of Ask Data (Module 4): its SQL guard allows only
 * the original tables. The investigation agent reads them through its own
 * tools, which filter by the caller's client.
 */
import type { ParticipantRow } from './seed';
import { rng } from './synthetic-reports';

export const CAMPAIGN_SCHEMA = `
-- A campaign: a client invites a group of participants to take one assessment
-- between launched_on and closes_on. Completion rate of a campaign =
-- completed invitations / all its invitations.
CREATE TABLE campaigns (
  id               TEXT PRIMARY KEY,     -- e.g. 'CMP-0104'
  client_id        TEXT NOT NULL REFERENCES clients(id),
  name             TEXT NOT NULL,        -- e.g. 'Q4 2026 development check-in'
  assessment_id    TEXT NOT NULL REFERENCES assessments(id),
  launched_on      TEXT NOT NULL,        -- ISO date; invitations sent that day
  closes_on        TEXT NOT NULL,        -- ISO date; not completed by then = expired
  reminder_sender  TEXT NOT NULL         -- address reminders were sent from
);

-- One participant invited to one campaign.
--   completed: submitted on completed_on (on or before closes_on)
--   expired:   the campaign closed first; started_on is set if they began
CREATE TABLE campaign_invitations (
  id              TEXT PRIMARY KEY,      -- e.g. 'CI-00001'
  campaign_id     TEXT NOT NULL REFERENCES campaigns(id),
  client_id       TEXT NOT NULL REFERENCES clients(id),  -- same as the campaign's
  participant_id  TEXT NOT NULL REFERENCES participants(id),
  status          TEXT NOT NULL CHECK (status IN ('completed', 'expired')),
  invited_on      TEXT NOT NULL,         -- ISO date
  started_on      TEXT,                  -- NULL if never started
  completed_on    TEXT,                  -- set only when completed
  UNIQUE (campaign_id, participant_id)
);

-- A reminder email sent to an invitation that was not completed yet.
CREATE TABLE campaign_reminders (
  id             TEXT PRIMARY KEY,       -- e.g. 'CR-00001'
  invitation_id  TEXT NOT NULL REFERENCES campaign_invitations(id),
  client_id      TEXT NOT NULL REFERENCES clients(id),
  sent_on        TEXT NOT NULL,          -- ISO date
  delivery       TEXT NOT NULL CHECK (delivery IN ('delivered', 'bounced'))
);

CREATE INDEX idx_campaigns_client ON campaigns(client_id);
CREATE INDEX idx_invitations_client ON campaign_invitations(client_id, campaign_id);
CREATE INDEX idx_reminders_client ON campaign_reminders(client_id, invitation_id);
`;

/** Campaign tables in dependency order (children last). */
export const CAMPAIGN_TABLES = [
  'campaigns',
  'campaign_invitations',
  'campaign_reminders',
] as const;

export interface CampaignRow {
  id: string;
  client_id: string;
  name: string;
  assessment_id: string;
  launched_on: string;
  closes_on: string;
  reminder_sender: string;
}
export interface InvitationRow {
  id: string;
  campaign_id: string;
  client_id: string;
  participant_id: string;
  status: 'completed' | 'expired';
  invited_on: string;
  started_on: string | null;
  completed_on: string | null;
}
export interface ReminderRow {
  id: string;
  invitation_id: string;
  client_id: string;
  sent_on: string;
  delivery: 'delivered' | 'bounced';
}

export interface CampaignData {
  /** Extra participants (the people invited, on top of the existing ones). */
  participants: ParticipantRow[];
  campaigns: CampaignRow[];
  campaign_invitations: InvitationRow[];
  campaign_reminders: ReminderRow[];
}

const plusDays = (iso: string, days: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

const QUARTERS = [
  { q: 'Q1', launched: '2026-02-02' },
  { q: 'Q2', launched: '2026-05-04' },
  { q: 'Q3', launched: '2026-08-03' },
  { q: 'Q4', launched: '2026-11-02' },
];

interface ClientPlan {
  clientId: string;
  domain: string;
  assessmentId: string;
  sender: string;
  /** How many people to add, and in which departments. */
  newPeople: [department: string, count: number][];
  /** Chance that someone completes, if nothing gets in the way. */
  propensity: (department: string) => number;
  /** The Q4 changes (C-01 only). */
  q4?: { windowDays: number; sender: string; bouncesFor: string };
}

const PLANS: ClientPlan[] = [
  {
    clientId: 'C-01',
    domain: 'lumenfreight.example',
    assessmentId: 'A-WPI',
    sender: 'talent@lumenfreight.example',
    newPeople: [
      ['Operations', 28],
      ['Customer Success', 15],
      ['Sales', 14],
      ['Engineering', 12],
      ['Finance', 9],
      ['People', 7],
    ],
    propensity: (dept) => (dept === 'Sales' ? 0.62 : 0.84),
    q4: {
      windowDays: 14,
      sender: 'noreply@mailer.talentcloud.example',
      bouncesFor: 'Operations',
    },
  },
  {
    clientId: 'C-02',
    domain: 'harborpine.example',
    assessmentId: 'A-RAT',
    sender: 'people@harborpine.example',
    newPeople: [
      ['Operations', 14],
      ['Sales', 8],
      ['Finance', 7],
      ['Engineering', 6],
      ['People', 5],
      ['Customer Success', 6],
    ],
    propensity: () => 0.76,
  },
];

const TITLES: Record<string, string[]> = {
  Operations: ['Operations Analyst', 'Site Manager', 'Head of Operations'],
  Finance: ['Financial Analyst', 'Finance Manager', 'Finance Director'],
  Engineering: ['Software Engineer', 'Engineering Manager', 'VP Engineering'],
  Sales: ['Account Executive', 'Sales Manager', 'Head of Sales'],
  People: ['HR Advisor', 'HR Business Partner', 'Chief People Officer'],
  'Customer Success': [
    'Support Specialist',
    'Customer Success Manager',
    'Director of Customer Success',
  ],
};
const LEVELS: ParticipantRow['level'][] = [
  'individual contributor',
  'manager',
  'senior leader',
  'executive',
];
const FIRST = [
  'Ada',
  'Bram',
  'Cleo',
  'Dev',
  'Esme',
  'Finn',
  'Gia',
  'Hugo',
  'Isla',
  'Jonah',
  'Kira',
  'Luca',
  'Mira',
  'Nico',
  'Orla',
  'Pax',
  'Quinn',
  'Rhea',
  'Soren',
  'Tess',
];
const LAST = [
  'Abernathy',
  'Brightwater',
  'Castellane',
  'Dunmore',
  'Everly',
  'Fenwick',
  'Greystone',
  'Hartwell',
  'Islington',
  'Juniper',
  'Kingsley',
  'Larkspur',
  'Marchetti',
  'Novak-Reid',
  'Okonkwo-Hale',
  'Penrose',
];

/**
 * Builds the campaign data. existing: the participants already in the seed
 * (they are invited too). Uses its own random stream, so the existing rows
 * do not change.
 */
export function buildCampaignData(
  existing: ParticipantRow[],
  seed = 42,
): CampaignData {
  const rand = rng(seed + 1000);
  const usedNames = new Set(existing.map((p) => p.full_name));
  const participants: ParticipantRow[] = [];
  const campaigns: CampaignRow[] = [];
  const invitations: InvitationRow[] = [];
  const reminders: ReminderRow[] = [];
  let nextPerson = 2001;

  for (const plan of PLANS) {
    // The people: everyone the client already has, plus new ones.
    for (const [department, count] of plan.newPeople) {
      for (let n = 0; n < count; n++) {
        let name: string;
        do {
          name = `${FIRST[Math.floor(rand() * FIRST.length)]} ${LAST[Math.floor(rand() * LAST.length)]}`;
        } while (usedNames.has(name));
        usedNames.add(name);
        const roll = rand();
        const level = roll < 0.6 ? 0 : roll < 0.9 ? 1 : roll < 0.98 ? 2 : 3;
        participants.push({
          id: `P-${nextPerson++}`,
          client_id: plan.clientId,
          full_name: name,
          email: `${name
            .toLowerCase()
            .replace(/[^a-z ]/g, '')
            .replace(/ /g, '.')}@${plan.domain}`,
          job_title: TITLES[department][Math.min(level, 2)],
          department,
          level: LEVELS[level],
          hired_on: plusDays('2013-01-01', Math.floor(rand() * 4300)),
        });
      }
    }
    const people = [...existing, ...participants].filter(
      (p) => p.client_id === plan.clientId,
    );

    for (const [i, { q, launched }] of QUARTERS.entries()) {
      const isQ4 = q === 'Q4' && plan.q4;
      const windowDays = isQ4 ? plan.q4!.windowDays : 28;
      const campaign: CampaignRow = {
        id: `CMP-${plan.clientId.slice(2)}${String(i + 1).padStart(2, '0')}`,
        client_id: plan.clientId,
        name: `${q} 2026 development check-in`,
        assessment_id: plan.assessmentId,
        launched_on: launched,
        closes_on: plusDays(launched, windowDays),
        reminder_sender: isQ4 ? plan.q4!.sender : plan.sender,
      };
      campaigns.push(campaign);
      // Reminders go out on these days to anyone not finished yet.
      const reminderDays = windowDays === 28 ? [7, 14, 21] : [5, 10];

      for (const p of people) {
        // How the person would behave with a 28-day window and reminders.
        const wouldComplete = rand() < plan.propensity(p.department);
        const day =
          rand() < 0.72
            ? 1 + Math.floor(rand() * 14) // days 1 to 14
            : 15 + Math.floor(rand() * 13); // days 15 to 27
        const bounced = Boolean(isQ4 && p.department === plan.q4!.bouncesFor);
        // Without reminders, most people who would finish after the first
        // week never come back to it.
        const lostToBounce = bounced && day > 7 && rand() < 0.8;
        const completes = wouldComplete && day <= windowDays && !lostToBounce;
        const startedEarly = rand() < 0.45;
        const startDay = 1 + Math.floor(rand() * Math.max(1, day - 1));

        let started: string | null = null;
        if (completes) started = plusDays(launched, Math.min(startDay, day));
        else if (wouldComplete && day > windowDays)
          // Was on track for a late finish: began, then the window closed.
          started = plusDays(launched, Math.min(startDay, windowDays - 1));
        else if (startedEarly)
          started = plusDays(
            launched,
            1 + Math.floor(rand() * (windowDays - 2)),
          );

        const invitation: InvitationRow = {
          id: `CI-${String(invitations.length + 1).padStart(5, '0')}`,
          campaign_id: campaign.id,
          client_id: plan.clientId,
          participant_id: p.id,
          status: completes ? 'completed' : 'expired',
          invited_on: launched,
          started_on: started,
          completed_on: completes ? plusDays(launched, day) : null,
        };
        invitations.push(invitation);

        for (const d of reminderDays) {
          if (completes && day <= d) break; // already done by then
          reminders.push({
            id: `CR-${String(reminders.length + 1).padStart(5, '0')}`,
            invitation_id: invitation.id,
            client_id: plan.clientId,
            sent_on: plusDays(launched, d),
            delivery: bounced
              ? rand() < 0.95
                ? 'bounced'
                : 'delivered'
              : rand() < 0.01
                ? 'bounced'
                : 'delivered',
          });
        }
      }
    }
  }

  return {
    participants,
    campaigns,
    campaign_invitations: invitations,
    campaign_reminders: reminders,
  };
}
