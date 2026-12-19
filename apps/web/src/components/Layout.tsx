import { Outlet } from 'react-router-dom';
import { AppHeader } from './AppHeader';
import { MainNav } from './MainNav';

export function Layout() {
  return (
    <div className="flex min-h-screen flex-col">
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:py-8">
        <div className="overflow-hidden rounded-2xl border border-blue-950/30 shadow-lg">
          <AppHeader />
          <MainNav />
        </div>
        <div className="mt-8">
          <Outlet />
        </div>
      </main>

      <footer className="border-t border-slate-200 bg-white py-4">
        <div className="mx-auto max-w-6xl px-4 text-xs text-slate-500">
          Lähde:{' '}
          <a
            className="underline hover:text-slate-700"
            href="https://www.hankintailmoitukset.fi/"
            target="_blank"
            rel="noreferrer"
          >
            Hilma / hankintailmoitukset.fi
          </a>{' '}
          (avoin data). Yhteenvedot ovat tekoälyn tuottamia eivätkä virallisia tietoja.
        </div>
      </footer>
    </div>
  );
}
