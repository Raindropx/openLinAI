import { Spin } from 'antd'
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Route, Routes, useLocation } from 'react-router-dom'
import pkg from '../../package.json'
import { usePopupTouchScrollGuard } from './hooks/usePopupTouchScrollGuard'
import { Header } from './pages/common/Header'
import {
  MobileBottomNavigation,
  MobilePullBalance,
  MobileTopBar,
} from './pages/common/MobileNavigation'
import { openNotificationModal } from './pages/common/Notification'
import { appRoutes } from './routes'
import { useGlobalStore } from './store/global'
import { AppThemeProvider } from './theme'

const StudioPage = lazy(() =>
  import('./pages/common/Studio').then((m) => ({ default: m.StudioPage })),
)

const routeFallback = (
  <div className="flex h-full min-h-[240px] items-center justify-center">
    <Spin />
  </div>
)

function App() {
  usePopupTouchScrollGuard()
  const { pathname } = useLocation()
  const scrollRootRef = useRef<HTMLElement>(null)
  const studioActive = pathname === '/studio'
  const [studioVisited, setStudioVisited] = useState(studioActive)
  useEffect(() => {
    if (studioActive) setStudioVisited(true)
  }, [studioActive])

  useLayoutEffect(() => {
    if (scrollRootRef.current) scrollRootRef.current.scrollTop = 0
  }, [pathname])

  useEffect(() => {
    useGlobalStore.getState().fetchConfig()

    // 检查版本号并弹出通知
    const currentVersion = pkg.version
    const storedVersion = localStorage.getItem('app_version')
    if (storedVersion !== currentVersion) {
      openNotificationModal()
      localStorage.setItem('app_version', currentVersion)
    }
  }, [])

  return (
    <AppThemeProvider>
      <div className="app-shell flex h-dvh overflow-hidden bg-[#101216] font-sans text-slate-100">
        <Header />
        <MobilePullBalance disabled={studioActive}>
          <MobileTopBar />
          <main
            ref={scrollRootRef}
            className="min-h-0 min-w-0 flex-1 overflow-auto overscroll-contain"
            data-mobile-scroll-root
          >
            {(studioVisited || studioActive) && (
              <div
                style={{
                  display: studioActive ? 'block' : 'none',
                  height: '100%',
                }}
              >
                <Suspense fallback={routeFallback}>
                  <StudioPage active={studioActive} />
                </Suspense>
              </div>
            )}
            <Suspense fallback={routeFallback}>
              <Routes>
                {appRoutes.map((route) => (
                  <Route
                    key={route.key}
                    path={route.path}
                    element={route.element}
                  />
                ))}
              </Routes>
            </Suspense>
          </main>
          <MobileBottomNavigation />
        </MobilePullBalance>
      </div>
    </AppThemeProvider>
  )
}

export default App
