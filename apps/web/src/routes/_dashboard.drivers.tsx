import { createFileRoute } from '@tanstack/react-router'
import { Page } from '../views/DriversPage'

export const Route = createFileRoute('/_dashboard/drivers')({ component: Page })
