import type { ReactElement, ReactNode } from 'react';
import type { SessionUser } from '../../src/shared/schemas';
import { Button } from './ui';

interface LayoutProps {
  user: SessionUser | null;
  path: string;
  onSignOut: () => void;
  children: ReactNode;
}

interface NavItem {
  href: string;
  label: string;
  match: (path: string) => boolean;
  authOnly: boolean;
}

const NAV_ITEMS: NavItem[] = [
  { href: '#/incidents', label: 'Response queue', match: (path) => path.startsWith('/incidents'), authOnly: true },
  { href: '#/signals', label: 'Signals', match: (path) => path.startsWith('/signals'), authOnly: true },
  {
    href: '#/directory',
    label: 'Responders',
    match: (path) => path.startsWith('/directory'),
    authOnly: true,
  },
  { href: '#/account', label: 'Account', match: (path) => path.startsWith('/account'), authOnly: true },
  { href: '#/report', label: 'Report intake', match: (path) => path.startsWith('/report'), authOnly: false },
];

export function Layout({ user, path, onSignOut, children }: LayoutProps): ReactElement {
  return (
    <div className="app">
      <a className="skip-link" href="#main">
        Skip to main content
      </a>

      <header className="app-header">
        <div className="app-header__inner">
          <a className="brand" href={user ? '#/incidents' : '#/report'}>
            <span className="brand__mark" aria-hidden="true">
              LB
            </span>
            <span className="brand__text">
              Lifeline Bridge
              <span className="brand__tagline">Intent → verified action</span>
            </span>
          </a>

          <nav className="nav" aria-label="Primary">
            <ul>
              {NAV_ITEMS.filter((item) => !item.authOnly || user).map((item) => {
                const active = item.match(path);
                return (
                  <li key={item.href}>
                    <a href={item.href} aria-current={active ? 'page' : undefined}>
                      {item.label}
                    </a>
                  </li>
                );
              })}
            </ul>
          </nav>

          <div className="app-header__account">
            {user ? (
              <>
                <span className="account__name">
                  <span className="account__label">Signed in as</span> {user.displayName}
                </span>
                <Button variant="ghost" onClick={onSignOut}>
                  Sign out
                </Button>
              </>
            ) : (
              <a className="btn btn--secondary" href="#/login">
                Operator sign in
              </a>
            )}
          </div>
        </div>
      </header>

      <main id="main" className="app-main" tabIndex={-1}>
        {children}
      </main>

      <footer className="app-footer">
        <p>
          Lifeline Bridge · reports are triaged by people, never dispatched automatically. Emergencies: call your local
          emergency number.
        </p>
      </footer>
    </div>
  );
}
