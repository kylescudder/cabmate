import { QueryClientProvider } from '@tanstack/react-query'
import {
  getRouteApi,
  rootRouteId,
  HeadContent,
  Outlet,
  Scripts
} from '@tanstack/react-router'
import type { ReactNode } from 'react'
import { Toaster } from '../components/ui/sonner'
import { UnitsProvider } from '../lib/units'

const routeApi = getRouteApi(rootRouteId)

export function Root() {
  const { queryClient } = routeApi.useRouteContext()
  return (
    <>
      <QueryClientProvider client={queryClient}>
        <UnitsProvider>
          <Outlet />
        </UnitsProvider>
      </QueryClientProvider>
      <Toaster />
    </>
  )
}

export function Document({ children }: { children: ReactNode }) {
  return (
    <html lang='en'>
      <head>
        <HeadContent />
      </head>
      <body className='min-h-screen'>
        {children}
        <Scripts />
      </body>
    </html>
  )
}
