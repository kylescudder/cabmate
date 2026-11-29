import { createFileRoute } from '@tanstack/react-router'
import { LiveMapPage } from '../views/LiveMapPage'

export const Route = createFileRoute('/_dashboard/')({
  ssr: false,
  component: LiveMapPage
})
