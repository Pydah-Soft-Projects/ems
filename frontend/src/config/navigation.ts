export type NavItem = {
  href: string;
  label: string;
  description?: string;
  exact?: boolean;
  icon:
    | 'dashboard'
    | 'regulations'
    | 'subjects'
    | 'organization'
    | 'exams'
    | 'fees'
    | 'reports'
    | 'remuneration'
    | 'seating-rooms'
    | 'seating-mapping'
    | 'seating-saved'
    | 'seating-d-form'
    | 'settings'
    | 'users'
    | 'internal-exams'
    | 'revaluations'
    | 'internal-marks'
    | 'marks-upload'
    | 'student-results'
    | 'duplicate-hall-tickets'
    | 'exam-calendar'
    | 'subject-reports'
    | 'application-reports'
    | 'fee-heads'
    | 'reconcile'
    | 'professionals'
    | 'due-management'
    | 'payment-reports'
    | 'regulation-internals';
  /** Any of these privileges unlocks the nav item. */
  privilege?: string | string[];
};

export type NavGroup = {
  title: string;
  /** Group icon key for clickable dropdown headers. */
  icon?:
    | 'overview'
    | 'academic'
    | 'internals'
    | 'externals'
    | 'examinations'
    | 'seating-plan'
    | 'results'
    | 'finance'
    | 'due-management'
    | 'administration';
  /** When false, renders items directly without a collapsible dropdown header. */
  collapsible?: boolean;
  items: NavItem[];
};

export const navigation: NavGroup[] = [
  {
    title: 'Overview',
    icon: 'overview',
    collapsible: false,
    items: [
      {
        href: '/dashboard',
        label: 'Dashboard',
        description: 'Portal overview and statistics',
        exact: true,
        icon: 'dashboard',
        privilege: 'dashboard:view',
      },
    ],
  },
  {
    title: 'Academic',
    icon: 'academic',
    items: [
      {
        href: '/dashboard/regulations',
        label: 'Regulations',
        description: 'Manage academic regulations',
        icon: 'regulations',
        privilege: 'regulations:read',
      },
      {
        href: '/dashboard/regulation-marks',
        label: 'Regulation Marks Setup',
        description: 'Regulation-based internal (CIE), external (SEE), and combined pass rules',
        icon: 'regulation-internals',
        privilege: [
          'regulations:internals:read',
          'regulations:internals:write',
        ],
      },
      {
        href: '/dashboard/subjects',
        label: 'Subjects',
        description: 'Subjects catalog and academic scope mappings',
        icon: 'subjects',
        privilege: ['subjects:read', 'mappings:read'],
      },
      {
        href: '/dashboard/organization',
        label: 'Organization',
        description: 'Colleges, programmes, and students (SDMS)',
        icon: 'organization',
        privilege: ['organization:read', 'students:read'],
      },
    ],
  },
  {
    title: 'Internals',
    icon: 'internals',
    items: [
      {
        href: '/dashboard/internal-exams',
        label: 'Internal Examinations',
        description: 'Create internal examination notifications',
        icon: 'internal-exams',
        privilege: ['internal_exams:read', 'internal_exams:write'],
      },
      {
        href: '/dashboard/internal-marks',
        label: 'Internal Marks Management',
        description: 'Internal marks monitoring, submission summaries, and lock/unlock workflows',
        icon: 'internal-marks',
        privilege: ['marks:read', 'marks:upload', 'exams:read', 'exams:results'],
      },
    ],
  },
  {
    title: 'Externals',
    icon: 'externals',
    items: [
      {
        href: '/dashboard/exams',
        label: 'External Fee Notifications',
        description: 'Create and manage external fee notifications',
        icon: 'exams',
        privilege: 'exams:read',
      },
      {
        href: '/dashboard/exam-dates',
        label: 'External Exam Dates Notifications',
        description: 'Schedule exam dates, sessions, and timetables for fee notifications',
        icon: 'exam-calendar',
        privilege: 'exams:read',
      },
      {
        href: '/dashboard/revaluations',
        label: 'Revaluations',
        description: 'Publish revaluation access by regulation and batch',
        icon: 'revaluations',
        privilege: 'revaluations:read',
      },
    ],
  },
  {
    title: 'Examinations',
    icon: 'examinations',
    items: [
      {
        href: '/dashboard/exam-calendar',
        label: 'Exam Calendar',
        description: 'Admin view of exam + late-fee timeline',
        icon: 'exam-calendar',
        privilege: 'exams:read',
      },
      {
        href: '/dashboard/duplicate-hall-tickets',
        label: 'Duplicate hall tickets',
        description: 'Raise request, collect fee, and print duplicate hall tickets',
        icon: 'duplicate-hall-tickets',
        privilege: [
          'exams:duplicate_hall_tickets:raise',
          'exams:duplicate_hall_tickets:print',
          'exams:hall_tickets',
          'fees:collect',
        ],
      },
      {
        href: '/dashboard/reports/subject-wise',
        label: 'Subject-wise Reports',
        description: 'Paid PIN numbers by timetable subject and exam date',
        icon: 'subject-reports',
        privilege: 'exams:read',
      },
      {
        href: '/dashboard/exam-reports',
        label: 'Exam Application Reports',
        description: 'Batch and branch wise application summary & paid counts',
        icon: 'application-reports',
        privilege: 'exams:read',
      },
      {
        href: '/dashboard/remuneration',
        label: 'Remuneration',
        description: 'Bills for external setters, evaluators & examiners',
        icon: 'remuneration',
        privilege: 'remuneration:read',
      },
    ],
  },
  {
    title: 'Seating Plan',
    icon: 'seating-plan',
    items: [
      {
        href: '/dashboard/seating-plan/rooms',
        label: 'Room Creation',
        description: 'Configure exam rooms, rows, columns & seating capacity',
        icon: 'seating-rooms',
        privilege: 'seating:read',
      },
      {
        href: '/dashboard/seating-plan/mapping',
        label: 'Seating Mapping',
        description: 'Order rooms, set strength & map appearing students via Excel',
        icon: 'seating-mapping',
        privilege: 'seating:read',
      },
      {
        href: '/dashboard/seating-plan/saved',
        label: 'Saved Seating Plans',
        description: 'Browse, inspect, print & export date-wise seating plans',
        icon: 'seating-saved',
        privilege: 'seating:read',
      },
      {
        href: '/dashboard/seating-plan/d-form',
        label: 'D-Form',
        description: 'Date, branch & notification-wise D-Form student list & print',
        icon: 'seating-d-form',
        privilege: 'seating:read',
      },
    ],
  },
  {
    title: 'Results',
    icon: 'results',
    items: [
      {
        href: '/dashboard/marks-upload',
        label: 'Marks Uploading',
        description: 'Import Internal, External, Main Exam & Revaluation marks via Excel & PDF',
        icon: 'marks-upload',
        privilege: ['marks:read', 'marks:upload'],
      },
      {
        href: '/dashboard/total-marks',
        label: 'Student Total Marks',
        description: 'Semester-wise student marks ledger, total marks summary, and PDF parsing marksheet upload',
        icon: 'student-results',
        privilege: ['marks:read', 'marks:upload', 'exams:read', 'exams:results', 'results:read'],
      },
      {
        href: '/dashboard/results',
        label: 'Student Results',
        description: 'Comprehensive student-wise result statement with internals, externals, semester & revaluations',
        icon: 'student-results',
        privilege: 'results:read',
      },
    ],
  },
  {
    title: 'Payments  ',
    icon: 'finance',
    items: [
      {
        href: '/dashboard/fees',
        label: 'Fees & Payments',
        description: 'Fee records and collections',
        icon: 'fees',
        privilege: ['fees:read', 'fees:collect'],
      },
      {
        href: '/dashboard/fees/fee-heads',
        label: 'Fee Heads Creation',
        description: 'Global & regulation-specific fee head master',
        icon: 'fee-heads',
        privilege: ['fees:read', 'fees:write', 'fees:collect'],
      },
      {
        href: '/dashboard/fees/self-online',
        label: 'Self Online reconcile',
        description: 'College UPI statements & verification',
        icon: 'reconcile',
        privilege: ['fees:reconcile', 'fees:read'],
      },
      {
        href: '/dashboard/reports',
        label: 'Payment Reports',
        description: 'Day / month wise paid students report',
        icon: 'payment-reports',
        privilege: ['fees:read'],
      },
      {
        href: '/dashboard/professionals',
        label: 'Professionals',
        description: 'External paper setters & examiners directory',
        icon: 'professionals',
        privilege: 'professionals:read',
      },
    ],
  },
  {
    title: 'Dues and Condonations',
    icon: 'due-management',
    collapsible: false,
    items: [
      {
        href: '/dashboard/due-management',
        label: 'Dues and Condonations',
        description: 'Fee dues, attendance condonations, and college slab configuration',
        icon: 'due-management',
        privilege: ['due_management:read', 'due_management:write'],
      },
    ],
  },
  {
    title: 'Administration',
    icon: 'administration',
    items: [
      {
        href: '/dashboard/settings',
        label: 'Settings',
        description: 'Payments, gateways, and regulation internals setup',
        icon: 'settings',
        privilege: ['settings:payments', 'regulations:read', 'regulations:write'],
      },
      {
        href: '/dashboard/user-management',
        label: 'User management',
        description: 'EMS roles, privileges, and HRMS-linked users',
        icon: 'users',
        privilege: ['users:read', 'roles:read', 'users:write', 'roles:write'],
      },
    ],
  },
];

export function findNavItem(pathname: string): NavItem | undefined {
  const flat = navigation.flatMap((g) => g.items);
  const matches = flat.filter((item) =>
    item.exact ? pathname === item.href : pathname.startsWith(item.href),
  );
  matches.sort((a, b) => b.href.length - a.href.length);
  return matches[0];
}
