import { type QueryClient } from '@tanstack/react-query'
import { createRootRouteWithContext } from '@tanstack/react-router'
import '../globals.css'
import { NotFoundPage } from '../views/NotFoundPage'
import { Root, Document } from '../views/RootLayout'

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()(
  {
    head: () => ({
      meta: [
        { charSet: 'utf-8' },
        { name: 'viewport', content: 'width=device-width, initial-scale=1' },
        { title: 'Cabmate — Your ETS2 companion' },
        { name: 'theme-color', content: '#121826' }
      ],
      links: [
        { rel: 'icon', href: '/favicon.svg', type: 'image/svg+xml' },
        { rel: 'apple-touch-icon', href: '/icon-512.png' },
        { rel: 'manifest', href: '/site.webmanifest' }
      ]
    }),
    component: Root,
    shellComponent: Document,
    notFoundComponent: NotFoundPage,
    errorComponent: () => (
      <p role='alert' className='p-8'>
        Unable to load Cabmate. Please try again.
      </p>
    )
  }
)
