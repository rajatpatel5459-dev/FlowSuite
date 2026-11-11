interface UnavailableApiNoticeProps {
  feature: string
  endpoints: string[]
}

export default function UnavailableApiNotice({ feature, endpoints }: UnavailableApiNoticeProps) {
  return (
    <section className="api-notice" aria-label={`${feature} API status`}>
      <span className="api-notice-icon" aria-hidden="true">i</span>
      <div>
        <h2>Workspace API not available yet</h2>
        <p>
          This {feature.toLowerCase()} screen is ready, but the backend endpoints are not implemented.
          No sample records are shown and changes are unavailable.
        </p>
        <details>
          <summary>Planned API routes</summary>
          <ul>{endpoints.map((endpoint) => <li key={endpoint}><code>{endpoint}</code></li>)}</ul>
        </details>
      </div>
    </section>
  )
}
