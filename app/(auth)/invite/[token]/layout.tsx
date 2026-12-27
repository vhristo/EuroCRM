import type { Metadata } from 'next'

export const metadata: Metadata = {
  title: 'Invitation – EuroCRM',
  // The address of this page lets whoever has it join a company
  referrer: 'no-referrer',
  robots: { index: false },
}

export default function InviteLayout({ children }: { children: React.ReactNode }) {
  return children
}
