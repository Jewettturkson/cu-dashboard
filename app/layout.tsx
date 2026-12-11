import type { Metadata, Viewport } from 'next'
import './globals.css'
import TopNav from '@/components/TopNav'
import BottomNav from '@/components/BottomNav'
import PWASetup from '@/components/PWASetup'
import DemoBanner from '@/components/DemoBanner'

export const metadata: Metadata = {
  title: 'Tallybead',
  description: 'Daily susu collection records for credit unions. Every deposit counted, every record matched.',
}

// Colours the phone's status bar to match the brand ink.
export const viewport: Viewport = {
  themeColor: '#16325C',
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <PWASetup />
        <DemoBanner />
        <TopNav />
        <main
          style={{
            maxWidth: 480,
            margin: '0 auto',
            padding: '24px 20px',
            /* bottom padding so content clears the fixed bottom nav on mobile */
            paddingBottom: 80,
            minHeight: '100vh',
          }}
        >
          {children}
        </main>
        <BottomNav />
      </body>
    </html>
  )
}
