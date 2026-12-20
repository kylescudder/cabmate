import { lazy, Suspense } from 'react'

const LiveMap = lazy(() =>
  import('../components/LiveMap').then((m) => ({ default: m.LiveMap }))
)

export function LiveMapPage() {
  return (
    <Suspense fallback={<p>Loading map…</p>}>
      <LiveMap />
    </Suspense>
  )
}
