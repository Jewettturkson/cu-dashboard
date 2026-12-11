import type { MetadataRoute } from 'next'

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'Tallybead',
    short_name: 'Tallybead',
    description: 'Daily susu collection records for credit unions: deposits, withdrawals, reconciliation',
    start_url: '/',
    display: 'standalone',
    background_color: '#ffffff',
    theme_color: '#16325C',
    icons: [
      { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  }
}
