import { NavLink } from 'react-router-dom';

function navClass({ isActive }: { isActive: boolean }): string {
  const base =
    'flex w-full items-center justify-center rounded-xl px-2 py-2.5 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-blue-950 sm:px-4 sm:py-3 sm:text-sm md:text-base';
  return isActive
    ? `${base} bg-gradient-to-r from-blue-500 via-sky-500 to-cyan-400 text-white shadow-md`
    : `${base} text-blue-100/80 hover:bg-white/10 hover:text-white`;
}

export function MainNav() {
  return (
    <nav
      aria-label="Päävalikko"
      className="grid w-full grid-cols-3 gap-1.5 border-t border-white/10 bg-blue-950 p-2 sm:grid-cols-5 sm:gap-2 sm:p-2.5"
    >
      <NavLink to="/" end className={navClass}>
        Dashboard
      </NavLink>
      <NavLink to="/yritykset" className={navClass}>
        Yritykset
      </NavLink>
      <NavLink to="/voitot" className={navClass}>
        Voitot
      </NavLink>
      <NavLink to="/avoimet" className={navClass}>
        Avoimet
      </NavLink>
      <NavLink to="/tietoa" className={navClass}>
        Tietoa
      </NavLink>
    </nav>
  );
}