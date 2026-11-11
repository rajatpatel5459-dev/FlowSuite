import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import Workspace from './app/Workspace'
import AcceptInvitationPage from './features/team/AcceptInvitationPage'
import type { User } from './types/auth'
import './App.css'

interface Session {
  accessToken: string
  user: User
}

interface ApiResponse {
  accessToken?: string
  user?: User
  message?: string
  error?: { message?: string }
}

function csrfCookie(): string {
  const entry = document.cookie.split(';').map((part) => part.trim())
    .find((part) => part.startsWith('flowsuite_csrf='))
  if (!entry) return ''
  try {
    return decodeURIComponent(entry.slice('flowsuite_csrf='.length))
  } catch {
    return ''
  }
}

async function request(path: string, method: 'GET' | 'POST', body?: object, token?: string): Promise<ApiResponse> {
  const csrf = method === 'POST' && (path.endsWith('/refresh') || path.endsWith('/logout'))
    ? csrfCookie()
    : ''
  const response = await fetch(`/api/v1/auth${path}`, {
    method,
    credentials: 'include',
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })

  if (response.status === 204) return {}
  const result = await response.json() as ApiResponse
  if (!response.ok) {
    throw new Error(result.error?.message ?? 'The request could not be completed. Please try again.')
  }
  return result
}

function navigateTo(path: string, setPath: (path: string) => void): void {
  window.history.pushState({}, '', path)
  setPath(window.location.pathname)
}

interface AuthShellProps {
  eyebrow: string
  title: string
  subtitle: string
  children: ReactNode
  footer: ReactNode
}

function AuthShell({ eyebrow, title, subtitle, children, footer }: AuthShellProps) {
  return (
    <main className="auth-page">
      <section className="auth-panel">
        <a className="brand" href="/" aria-label="FlowSuite home">
          <span className="brand-mark" aria-hidden="true">F</span>
          <span>FlowSuite</span>
        </a>
        <div className="auth-content">
          <p className="eyebrow">{eyebrow}</p>
          <h1>{title}</h1>
          <p className="auth-subtitle">{subtitle}</p>
          {children}
          <div className="auth-footer">{footer}</div>
        </div>
        <p className="legal-copy">© FlowSuite. All rights reserved.</p>
      </section>
      <aside className="auth-aside" aria-label="FlowSuite workspace overview">
        <div className="aside-glow aside-glow-one" />
        <div className="aside-glow aside-glow-two" />
        <div className="aside-content">
          <div className="flow-art" aria-hidden="true">
            <span className="flow-card flow-card-back" />
            <span className="flow-card flow-card-front">
              <span className="flow-card-heading" />
              <span className="flow-card-line" />
              <span className="flow-card-line short" />
              <span className="flow-card-check">✓</span>
            </span>
            <span className="flow-orbit orbit-one" />
            <span className="flow-orbit orbit-two" />
          </div>
          <p className="aside-kicker">Make room for meaningful work</p>
          <h2>Bring your team’s work into focus.</h2>
          <p className="aside-copy">Plan projects, connect with customers, and keep every next step moving forward.</p>
          <div className="aside-dots" aria-hidden="true"><span /><span /><span /></div>
        </div>
      </aside>
    </main>
  )
}

interface FormProps {
  onNavigate: (path: string) => void
}

let sessionRestore: Promise<ApiResponse> | null = null

function LoginForm({ onNavigate, onSuccess }: FormProps & { onSuccess: (session: Session) => void }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    setBusy(true)
    try {
      const result = await request('/login', 'POST', { email, password })
      if (!result.accessToken || !result.user) throw new Error('The server returned an invalid sign-in response.')
      onSuccess({ accessToken: result.accessToken, user: result.user })
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Sign in failed. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="auth-form" onSubmit={submit}>
      <label className="form-field">
        <span>Email address</span>
        <input autoComplete="email" type="email" required value={email} onChange={(event) => setEmail(event.target.value)} />
      </label>
      <div className="form-field">
        <div className="field-label-row">
          <label htmlFor="login-password">Password</label>
          <button className="text-button" type="button" onClick={() => onNavigate('/forgot-password')}>Forgot password?</button>
        </div>
        <input id="login-password" autoComplete="current-password" type="password" required value={password} onChange={(event) => setPassword(event.target.value)} />
      </div>
      {error && <p className="form-message error-message" role="alert">{error}</p>}
      <button className="primary-button" disabled={busy} type="submit">{busy ? 'Signing in…' : 'Sign in'}</button>
    </form>
  )
}

function RegisterForm({ onSuccess }: { onSuccess: (session: Session) => void }) {
  const [name, setName] = useState('')
  const [organizationName, setOrganizationName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    setBusy(true)
    try {
      const result = await request('/register', 'POST', { name, organizationName, email, password })
      if (!result.accessToken || !result.user) throw new Error('The server returned an invalid registration response.')
      onSuccess({ accessToken: result.accessToken, user: result.user })
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Registration failed. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="auth-form" onSubmit={submit}>
      <label className="form-field">
        <span>Your name</span>
        <input autoComplete="name" required maxLength={120} value={name} onChange={(event) => setName(event.target.value)} />
      </label>
      <label className="form-field">
        <span>Organization name</span>
        <input autoComplete="organization" required maxLength={160} value={organizationName} onChange={(event) => setOrganizationName(event.target.value)} />
      </label>
      <label className="form-field">
        <span>Email address</span>
        <input autoComplete="email" type="email" required value={email} onChange={(event) => setEmail(event.target.value)} />
      </label>
      <div className="form-field">
        <label htmlFor="register-password">Password</label>
        <input id="register-password" aria-describedby="register-password-hint" autoComplete="new-password" type="password" required minLength={12} value={password} onChange={(event) => setPassword(event.target.value)} />
        <small id="register-password-hint">Use at least 12 characters.</small>
      </div>
      {error && <p className="form-message error-message" role="alert">{error}</p>}
      <button className="primary-button" disabled={busy} type="submit">{busy ? 'Creating account…' : 'Create account'}</button>
      <p className="form-note">Your organization starts on the Free plan. No payment details required.</p>
    </form>
  )
}

function ForgotPasswordForm({ onNavigate }: FormProps) {
  const [email, setEmail] = useState('')
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    setMessage('')
    setBusy(true)
    try {
      const result = await request('/password-reset/request', 'POST', { email })
      setMessage(result.message ?? 'If an account exists for this address, reset instructions will be sent.')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The request could not be completed.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="auth-form" onSubmit={submit}>
      <label className="form-field">
        <span>Email address</span>
        <input autoComplete="email" type="email" required value={email} onChange={(event) => setEmail(event.target.value)} />
      </label>
      {error && <p className="form-message error-message" role="alert">{error}</p>}
      {message && <p className="form-message success-message" role="status">{message}</p>}
      <button className="primary-button" disabled={busy} type="submit">{busy ? 'Sending…' : 'Send reset link'}</button>
      <button className="back-button" type="button" onClick={() => onNavigate('/login')}>← Back to sign in</button>
    </form>
  )
}

function ResetPasswordForm({ onNavigate }: FormProps) {
  const token = new URLSearchParams(window.location.search).get('token') ?? ''
  const [password, setPassword] = useState('')
  const [message, setMessage] = useState('')
  const [error, setError] = useState(token ? '' : 'This reset link is incomplete. Request a new one.')
  const [busy, setBusy] = useState(false)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    setMessage('')
    setBusy(true)
    try {
      const result = await request('/password-reset/confirm', 'POST', { token, password })
      setMessage(result.message ?? 'Your password has been updated.')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Password reset failed. Request a new link.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="auth-form" onSubmit={submit}>
      <div className="form-field">
        <label htmlFor="reset-password">New password</label>
        <input id="reset-password" aria-describedby="reset-password-hint" autoComplete="new-password" type="password" required minLength={12} value={password} onChange={(event) => setPassword(event.target.value)} />
        <small id="reset-password-hint">Use at least 12 characters.</small>
      </div>
      {error && <p className="form-message error-message" role="alert">{error}</p>}
      {message && <p className="form-message success-message" role="status">{message}</p>}
      <button className="primary-button" disabled={busy || !token || Boolean(message)} type="submit">{busy ? 'Updating…' : 'Set new password'}</button>
      <button className="back-button" type="button" onClick={() => onNavigate('/login')}>← Back to sign in</button>
    </form>
  )
}

function App() {
  const [path, setPath] = useState(() => window.location.pathname)
  const initialPath = useRef(path)
  const [session, setSession] = useState<Session | null>(null)
  const [loading, setLoading] = useState(true)
  const [initialError, setInitialError] = useState('')

  useEffect(() => {
    const onPopState = () => setPath(window.location.pathname)
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [])

  useEffect(() => {
    let active = true
    async function restoreSession() {
      if (!csrfCookie() || initialPath.current === '/reset-password') {
        setLoading(false)
        return
      }
      try {
        sessionRestore ??= request('/refresh', 'POST')
        const result = await sessionRestore
        if (active && result.accessToken && result.user) {
          setSession({ accessToken: result.accessToken, user: result.user })
        }
      } catch (reason) {
        if (active && !(reason instanceof Error && /origin|csrf/i.test(reason.message))) {
          setInitialError(reason instanceof Error ? reason.message : 'Unable to restore your session.')
        }
      } finally {
        sessionRestore = null
        if (active) setLoading(false)
      }
    }
    void restoreSession()
    return () => { active = false }
  }, [])

  function onNavigate(nextPath: string) {
    navigateTo(nextPath, setPath)
    setInitialError('')
  }

  async function signOut() {
    await request('/logout', 'POST')
    setSession(null)
    onNavigate('/login')
  }

  if (loading) {
    return <main className="loading-screen" aria-label="Loading FlowSuite"><span className="loading-mark">F</span></main>
  }

  if (path === '/accept-invitation') {
    const token = new URLSearchParams(window.location.hash.slice(1)).get('token') ?? ''
    return (
      <AuthShell
        eyebrow="Team invitation"
        title="Join your FlowSuite organization"
        subtitle="Accept the invitation to continue to your organization."
        footer={<>Already joined? <button className="inline-link" onClick={() => onNavigate('/login')} type="button">Sign in</button></>}
      >
        <AcceptInvitationPage token={token} onNavigate={onNavigate} />
      </AuthShell>
    )
  }

  if (session) {
    return <Workspace user={session.user} accessToken={session.accessToken} onSignOut={signOut} />
  }

  if (path === '/register') {
    return (
      <AuthShell
        eyebrow="Get started"
        title="Create your account"
        subtitle="Set up your FlowSuite workspace in a few steps."
        footer={<>Already have an account? <button className="inline-link" onClick={() => onNavigate('/login')} type="button">Sign in</button></>}
      >
        {initialError && <p className="form-message error-message" role="alert">{initialError}</p>}
        <RegisterForm onSuccess={setSession} />
      </AuthShell>
    )
  }

  if (path === '/forgot-password') {
    return (
      <AuthShell
        eyebrow="Account recovery"
        title="Forgot your password?"
        subtitle="Enter your email and we’ll send instructions if an account is associated with it."
        footer={<>Remembered your password? <button className="inline-link" onClick={() => onNavigate('/login')} type="button">Sign in</button></>}
      >
        <ForgotPasswordForm onNavigate={onNavigate} />
      </AuthShell>
    )
  }

  if (path === '/reset-password') {
    return (
      <AuthShell
        eyebrow="Account recovery"
        title="Set a new password"
        subtitle="Choose a strong password to secure your account."
        footer={<>Back to <button className="inline-link" onClick={() => onNavigate('/login')} type="button">sign in</button></>}
      >
        <ResetPasswordForm onNavigate={onNavigate} />
      </AuthShell>
    )
  }

  return (
    <AuthShell
      eyebrow="Welcome back"
      title="Sign in to FlowSuite"
      subtitle="Your team’s projects and next steps, all in one place."
      footer={<>New to FlowSuite? <button className="inline-link" onClick={() => onNavigate('/register')} type="button">Create an account</button></>}
    >
      {initialError && <p className="form-message error-message" role="alert">{initialError}</p>}
      <LoginForm onNavigate={onNavigate} onSuccess={setSession} />
    </AuthShell>
  )
}

export default App
