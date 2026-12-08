import { useEffect, useRef, type ReactElement } from 'react';
import { ErrorBoundary } from './components/ErrorBoundary';
import { Layout } from './components/Layout';
import { EmptyState, LoadingState } from './components/ui';
import { AuthProvider, useAuth } from './lib/useAuth';
import { navigateTo, useHashRoute } from './lib/useHashRoute';
import { pageTitle } from './lib/format';
import { AccountPage } from './pages/AccountPage';
import { DashboardPage } from './pages/DashboardPage';
import { DirectoryPage } from './pages/DirectoryPage';
import { IncidentPage } from './pages/IncidentPage';
import { IntakePage } from './pages/IntakePage';
import { LoginPage } from './pages/LoginPage';
import { SignalsPage } from './pages/SignalsPage';

function Routes() {
  const { path } = useHashRoute();
  const { status, user, signOut } = useAuth();
  const firstRender = useRef(true);

  useEffect(() => {
    document.title = pageTitle(path);
  }, [path]);

  // A hash route does not reload the page, so assistive technology would
  // otherwise stay on the old content with no announcement. Move focus to the
  // main landmark on every navigation (never on the first paint).
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    document.getElementById('main')?.focus();
  }, [path]);

  // A signed-in operator landing on the login route belongs in the queue.
  useEffect(() => {
    if (status === 'signed-in' && path === '/login') navigateTo('/incidents');
  }, [status, path]);

  const handleSignOut = (): void => {
    void signOut()
      .catch(() => undefined)
      .finally(() => navigateTo('/login'));
  };

  let content: ReactElement;

  if (path === '/report') {
    content = <IntakePage signedIn={status === 'signed-in'} />;
  } else if (status === 'loading') {
    content = <LoadingState label="Checking your session…" />;
  } else if (status === 'signed-out') {
    content = <LoginPage />;
  } else if (path === '/' || path === '/incidents') {
    content = <DashboardPage />;
  } else if (path.startsWith('/incidents/')) {
    const id = decodeURIComponent(path.slice('/incidents/'.length));
    content = id ? <IncidentPage id={id} /> : <NotFound />;
  } else if (path === '/signals') {
    content = <SignalsPage />;
  } else if (path === '/directory') {
    content = <DirectoryPage />;
  } else if (path === '/account') {
    content = <AccountPage />;
  } else {
    content = <NotFound />;
  }

  return (
    <Layout user={user} path={path} onSignOut={handleSignOut}>
      {content}
    </Layout>
  );
}

function NotFound(): ReactElement {
  return (
    <EmptyState
      title="Page not found"
      description="That link does not point to a page in this console."
      action={
        <a className="btn btn--secondary" href="#/incidents">
          Back to the response queue
        </a>
      }
    />
  );
}

export default function App(): ReactElement {
  return (
    <AuthProvider>
      <ErrorBoundary>
        <Routes />
      </ErrorBoundary>
    </AuthProvider>
  );
}
