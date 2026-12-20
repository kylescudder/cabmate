import { createFileRoute } from '@tanstack/react-router'
import { DriverPage } from '../views/DriverPage'

export const Route = createFileRoute('/_dashboard/u/$name')({
  component: DriverPage
})
