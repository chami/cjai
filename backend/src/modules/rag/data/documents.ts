export interface RagDocument {
  id: string;
  title: string;
  text: string;
}

/** Sample knowledge base. Replace with your own content (files, DB, wiki...). */
export const DOCUMENTS: RagDocument[] = [
  {
    id: 'leave-policy',
    title: 'Leave Policy',
    text: 'Full-time employees receive 25 days of paid annual leave per year, plus public holidays. Unused leave up to 5 days can be carried over into the next calendar year. Leave requests must be submitted at least two weeks in advance through the HR portal and approved by your manager.',
  },
  {
    id: 'remote-work',
    title: 'Remote Work Policy',
    text: 'Employees may work remotely up to three days per week. Core collaboration hours are 10:00 to 15:00 local time, during which you should be reachable. Fully remote arrangements need written approval from a department head. A home-office stipend of 500 USD is available once per employee.',
  },
  {
    id: 'expenses',
    title: 'Expense Reimbursement',
    text: 'Submit expense claims within 30 days of purchase with receipts attached. Meals while travelling are reimbursed up to 60 USD per day. Flights must be booked through the company travel portal. Claims above 1000 USD require director approval and are paid in the next payroll cycle.',
  },
  {
    id: 'security',
    title: 'Security Basics',
    text: 'All laptops must use full-disk encryption and automatic screen lock after five minutes. Passwords must be stored in the company password manager and multi-factor authentication is mandatory for all systems. Report lost devices or suspected phishing to the security team within one hour.',
  },
  {
    id: 'onboarding',
    title: 'New Hire Onboarding',
    text: 'On the first day new hires receive a laptop, accounts and a buddy from their team. During the first week, complete the security training and meet your manager to agree 30-60-90 day goals. A probation review takes place after three months.',
  },
];
