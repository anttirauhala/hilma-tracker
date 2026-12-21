export function AppHeader() {
  return (
    <header className="relative overflow-hidden bg-gradient-to-br from-blue-500 via-sky-500 to-cyan-400 p-6 sm:p-8">
      <div className="pointer-events-none absolute -right-16 -top-20 h-56 w-56 rounded-full bg-white/15 blur-3xl" />
      <div className="pointer-events-none absolute -bottom-24 left-1/3 h-56 w-56 rounded-full bg-sky-300/35 blur-3xl" />
      <div className="pointer-events-none absolute right-1/4 top-1/2 h-32 w-32 rounded-full bg-cyan-200/50 blur-2xl" />
      <div className="relative flex items-center gap-6 lg:gap-8">
        <img
          src="/hilma-robot2.png"
          alt=""
          aria-hidden="true"
          className="pointer-events-none hidden h-40 w-auto shrink-0 select-none drop-shadow-xl lg:block xl:h-48"
        />

        <div className="min-w-0 flex-1">
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-blue-100/85">Hankinta Tracker</p>
          <h1 className="mt-2 text-2xl font-semibold tracking-tight text-white sm:text-3xl">
            Julkisen IT:n voittajat ja rahavirrat
          </h1>
          <p className="mt-2 max-w-2xl text-sm text-blue-50/95">
            Viimeisen 12 kuukauden sopimusarvot, toimialajakauma, tuoreimmat voitot ja avoimet
            kilpailutukset Hilma-ilmoituksista. Luvut perustuvat ilmoitettuihin arvoihin.
          </p>
        </div>
      </div>
    </header>
  );
}