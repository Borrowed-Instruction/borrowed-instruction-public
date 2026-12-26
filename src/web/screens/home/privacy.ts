// The privacy notice, shown on Home beside Guidelines & Governance. Placeholder text (Sahor,
// 2026-12-14) until Justin's notice replaces it. It must stay true to what the code does: a change
// to what BI keeps, its cookies, where data lives or what the browser stores changes this too
// (tests/config/privacy.test.ts checks the cookies and the browser's storage).
import { contactAddresses } from '../../contact'
import type { GuideSection } from './guidelines'

export const PRIVACY: { lead: string[]; sections: GuideSection[] } = {
  lead: [
    'This is a short placeholder, until BI’s full privacy notice is ready. It says plainly what BI keeps about you, where it’s kept, and how to have it deleted.',
  ],
  sections: [
    {
      id: 'keeps',
      num: '01',
      label: 'What BI keeps',
      intro: ['BI keeps only what it needs to run the library and keep it safe.'],
      blocks: [
        {
          heading: 'Your account',
          paras: [
            'Your email address, your username and your password. The password is kept only in a form that can’t be read back. Your email address is never shown to anyone; your username is shown beside what you add.',
            'If you turn on two-factor sign-in, BI also keeps the key your authenticator app makes its codes from, and when you last gave a code.',
          ],
        },
        {
          heading: 'What you add',
          paras: [
            'The pictures, labels and readings you add are public, under your username. Likes are shown only as counts. Your saves, your flags and your requests to remove a label are seen only by you and by the people who run BI.',
            'Anyone signed in can change a picture’s title, creator, year, location and link. BI keeps each change, with what was there before and after, and shows it with your username to people who are signed in.',
            'While you’re signed in, BI keeps a note of which pictures it drew for you, for Reading Mode and the home page, for about an hour.',
          ],
        },
        {
          heading: 'Pictures',
          paras: [
            'BI removes location data from every picture it keeps. Everyone sees only smaller copies; the full-size file stays private. The file exactly as you sent it is deleted within a day, unless the law requires BI to keep it.',
          ],
        },
        {
          heading: 'Your visits',
          paras: [
            'Like any website, BI’s servers see your internet address. It’s used to stop too many requests coming from one place, and it appears in the hosting companies’ logs, which are kept for a short time.',
          ],
        },
      ],
    },
    {
      id: 'cookies',
      num: '02',
      label: 'Cookies',
      intro: [
        'BI sets two cookies, only when you sign in, and only to keep you signed in. They go when you sign out. BI has no advertising or tracking cookies and no analytics, and stores nothing else in your browser.',
      ],
      blocks: [],
    },
    {
      id: 'where',
      num: '03',
      label: 'Where it’s kept',
      intro: [
        'Your account and what you add are kept in a database in London, run by Supabase. Pictures are stored by Cloudflare in Western Europe, and served from its network. BI’s server runs on Vercel, in London. Emails for signing in are sent by Resend, from Ireland. Emails to BI’s addresses are forwarded to the people who run BI.',
      ],
      blocks: [],
    },
    {
      id: 'deleting',
      num: '04',
      label: 'Deleting, and contact',
      intro: [
        'You can delete your own pictures, labels and readings at any time. Deleted things can stay in the database’s backups for about a week. A label or reading that has been flagged is kept out of view until the flag has been looked at.',
        'Changes you make to a picture’s details stay in its history. If your account is deleted, they stay there without your name.',
        `To have your account deleted, or to ask what BI holds about you, write to ${contactAddresses.hello}. To report a picture that breaks the law or your rights, write to ${contactAddresses.takedowns}.`,
        'If the law requires BI to keep something, BI keeps it out of view for as long as required. BI also keeps a record of each picture taken out of view, and why.',
      ],
      blocks: [],
    },
  ],
}
