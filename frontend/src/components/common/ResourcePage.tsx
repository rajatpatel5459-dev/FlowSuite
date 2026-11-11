import type { ReactNode } from 'react'
import UnavailableApiNotice from './UnavailableApiNotice'

interface ResourcePageProps {
  eyebrow: string
  title: string
  description: string
  actionLabel: string
  endpoints: string[]
  children?: ReactNode
}

export default function ResourcePage({
  eyebrow,
  title,
  description,
  actionLabel,
  endpoints,
  children,
}: ResourcePageProps) {
  return (
    <div className="page-stack">
      <header className="page-heading">
        <div>
          <p className="eyebrow">{eyebrow}</p>
          <h1>{title}</h1>
          <p>{description}</p>
        </div>
        <button className="primary-button" type="button" disabled title="Backend API not implemented">
          <span aria-hidden="true">＋</span> {actionLabel}
        </button>
      </header>
      <UnavailableApiNotice feature={title} endpoints={endpoints} />
      {children}
      <section className="empty-panel">
        <div className="empty-icon" aria-hidden="true">◇</div>
        <h2>No {title.toLowerCase()} to show</h2>
        <p>Records will appear here when the organization-scoped API is available.</p>
        <button className="secondary-button" type="button" disabled title="Backend API not implemented">
          {actionLabel}
        </button>
      </section>
    </div>
  )
}
