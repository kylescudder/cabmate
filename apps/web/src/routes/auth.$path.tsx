import { createFileRoute } from '@tanstack/react-router'
import { AuthPage } from '../views/AuthPage'

export const Route = createFileRoute('/auth/$path')({
  head: () => ({ meta: [{ title: 'Sign in | Cabmate' }] }),
  component: AuthPage
})
