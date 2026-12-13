import { Link } from '@tanstack/react-router'
import { Nav } from '../components/Nav'
import { Button } from '../components/ui/button'

export function NotFoundPage() {
  return (
    <>
      <Nav publicView />
      <main id='main' className='mx-auto max-w-6xl px-6 py-16'>
        <p className='text-primary mb-3 text-sm font-bold tracking-wide uppercase'>
          Error 404
        </p>
        <h1 className='text-4xl font-bold tracking-tight'>Page not found</h1>
        <p className='text-muted-foreground mt-4 max-w-[38ch] leading-relaxed'>
          There&apos;s nothing at this address.
        </p>
        <Button asChild size='lg' className='mt-8 px-4'>
          <Link to='/'>Back to the map</Link>
        </Button>
      </main>
    </>
  )
}
