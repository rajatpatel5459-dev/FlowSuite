import { useCallback, useEffect, useState } from 'react'
import { apiRequest } from '../../services/api/client'

interface BillingPlan {
  id: string
  name: string
  monthlyPrice: number
  currency: string
  billingCycle: 'MONTHLY' | 'YEARLY'
  seatLimit: number
  projectLimit: number | null
  apiRequestsPerMonth: number
  features: { ADVANCED_ANALYTICS: boolean }
  isCurrent: boolean
}

interface UsageMetric {
  used: number
  limit: number | null
  upgradePlan: string | null
}

interface BillingUsage {
  period: { start: string; end: string }
  subscriptionStatus: string
  plan: BillingPlan
  seats: UsageMetric
  projects: UsageMetric
  apiRequests: UsageMetric
}

interface Subscription {
  status: string
  billingCycle: 'MONTHLY' | 'YEARLY'
  renewsAt: string | null
  graceEndsAt: string | null
  plan: BillingPlan
  effectivePlan: BillingPlan
}

interface Invoice {
  id: string
  number: string | null
  status: string | null
  currency: string
  amountPaid: number
  amountDue: number
  createdAt: string
  hostedInvoiceUrl: string | null
  invoicePdfUrl: string | null
}

interface BillingPageData {
  plans: BillingPlan[]
  usage: BillingUsage | null
  subscription: Subscription | null
  invoices: Invoice[]
  invoiceHasMore: boolean
  invoiceNextCursor: string | null
}

interface BillingPageProps {
  accessToken: string
  role: string
}

function price(amount: number, currency: string): string {
  return new Intl.NumberFormat(undefined, { style: 'currency', currency, maximumFractionDigits: 0 }).format(amount)
}

function usageLabel(metric: UsageMetric): string {
  return metric.limit === null ? `${metric.used} used · Unlimited` : `${metric.used} / ${metric.limit}`
}

async function fetchBillingPage(accessToken: string, canViewUsage: boolean, isOwner: boolean, invoicePageSize: number): Promise<BillingPageData> {
  const plansResult = await apiRequest<{ items: BillingPlan[] }>('/v1/billing/plans', accessToken)
  const usage = canViewUsage
    ? await apiRequest<BillingUsage>('/v1/billing/usage', accessToken)
    : null
  const [subscriptionResult, invoiceResult] = isOwner
    ? await Promise.all([
      apiRequest<{ item: Subscription }>('/v1/billing/subscription', accessToken),
      apiRequest<{ items: Invoice[]; hasMore: boolean; nextCursor: string | null }>(`/v1/billing/invoices?pageSize=${invoicePageSize}`, accessToken),
    ])
    : [null, null]
  return {
    plans: plansResult.items,
    usage,
    subscription: subscriptionResult?.item ?? null,
    invoices: invoiceResult?.items ?? [],
    invoiceHasMore: invoiceResult?.hasMore ?? false,
    invoiceNextCursor: invoiceResult?.nextCursor ?? null,
  }
}

function BillingUsageCard({ label, metric }: { label: string; metric: UsageMetric }) {
  const percent = metric.limit === null || metric.limit === 0
    ? 0
    : Math.min(100, (metric.used / metric.limit) * 100)
  const reached = metric.limit !== null && metric.used >= metric.limit
  return (
    <article className={`billing-usage-card${reached ? ' billing-limit-reached' : ''}`}>
      <div className="billing-usage-heading"><h3>{label}</h3><strong>{usageLabel(metric)}</strong></div>
      {metric.limit !== null && <div
        aria-label={`${label} usage`}
        aria-valuemax={metric.limit}
        aria-valuemin={0}
        aria-valuenow={Math.min(metric.used, metric.limit)}
        className="billing-progress"
        role="progressbar"
      ><span style={{ width: `${percent}%` }} /></div>}
      {reached && <p className="billing-limit-message">
        {metric.upgradePlan
          ? `Limit reached. Upgrade to ${metric.upgradePlan} for more ${label.toLowerCase()}.`
          : 'This plan limit has been reached.'}
      </p>}
    </article>
  )
}

export default function BillingPage({ accessToken, role }: BillingPageProps) {
  const [plans, setPlans] = useState<BillingPlan[]>([])
  const [usage, setUsage] = useState<BillingUsage | null>(null)
  const [subscription, setSubscription] = useState<Subscription | null>(null)
  const [invoices, setInvoices] = useState<Invoice[]>([])
  const [invoicePage, setInvoicePage] = useState(1)
  const [invoicePageSize, setInvoicePageSize] = useState(20)
  const [invoicePages, setInvoicePages] = useState<Invoice[][]>([])
  const [invoiceMoreByPage, setInvoiceMoreByPage] = useState<boolean[]>([])
  const [invoiceCursorByPage, setInvoiceCursorByPage] = useState<(string | null)[]>([])
  const [invoiceLoading, setInvoiceLoading] = useState(false)
  const [loading, setLoading] = useState(true)
  const [busyPlan, setBusyPlan] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const isOwner = role === 'OWNER'
  const canViewUsage = isOwner || role === 'ADMIN'

  const refresh = useCallback(async () => {
    try {
      const result = await fetchBillingPage(accessToken, canViewUsage, isOwner, invoicePageSize)
      setError('')
      setPlans(result.plans)
      if (result.usage) setUsage(result.usage)
      if (result.subscription) {
        setSubscription(result.subscription)
        setInvoices(result.invoices)
        setInvoicePages([result.invoices])
        setInvoiceMoreByPage([result.invoiceHasMore])
        setInvoiceCursorByPage([result.invoiceNextCursor])
        setInvoicePage(1)
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to load billing information.')
    } finally {
      setLoading(false)
    }
  }, [accessToken, canViewUsage, invoicePageSize, isOwner])

  useEffect(() => {
    let current = true
    fetchBillingPage(accessToken, canViewUsage, isOwner, invoicePageSize)
      .then((result) => {
        if (!current) return
        setError('')
        setPlans(result.plans)
        if (result.usage) setUsage(result.usage)
        if (result.subscription) {
          setSubscription(result.subscription)
          setInvoices(result.invoices)
          setInvoicePages([result.invoices])
          setInvoiceMoreByPage([result.invoiceHasMore])
          setInvoiceCursorByPage([result.invoiceNextCursor])
          setInvoicePage(1)
        }
      })
      .catch((reason: unknown) => {
        if (current) setError(reason instanceof Error ? reason.message : 'Unable to load billing information.')
      })
      .finally(() => { if (current) { setLoading(false); setInvoiceLoading(false) } })
    return () => { current = false }
  }, [accessToken, canViewUsage, invoicePageSize, isOwner])

  async function nextInvoicePage() {
    if (invoicePage < invoicePages.length) {
      setInvoices(invoicePages[invoicePage])
      setInvoicePage((current) => current + 1)
      return
    }
    const cursor = invoiceCursorByPage[invoicePage - 1]
    if (!cursor) return
    setInvoiceLoading(true)
    setError('')
    try {
      const query = new URLSearchParams({ pageSize: String(invoicePageSize), startingAfter: cursor })
      const result = await apiRequest<{ items: Invoice[]; hasMore: boolean; nextCursor: string | null }>(`/v1/billing/invoices?${query}`, accessToken)
      setInvoices(result.items)
      setInvoicePages((current) => [...current.slice(0, invoicePage), result.items])
      setInvoiceMoreByPage((current) => [...current.slice(0, invoicePage), result.hasMore])
      setInvoiceCursorByPage((current) => [...current.slice(0, invoicePage), result.nextCursor])
      setInvoicePage((current) => current + 1)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to load more invoices.')
    } finally {
      setInvoiceLoading(false)
    }
  }

  async function changePlan(plan: BillingPlan) {
    setBusyPlan(plan.id)
    setError('')
    setNotice('')
    try {
      const result = await apiRequest<{ checkoutUrl?: string; planChange: string; effectiveAt?: string | null }>(
        '/v1/billing/plan-changes',
        accessToken,
        { method: 'POST', body: { planId: plan.id } },
      )
      if (result.checkoutUrl) {
        window.location.assign(result.checkoutUrl)
        return
      }
      if (result.planChange === 'downgrade_scheduled' || result.planChange === 'cancellation_scheduled') {
        const when = result.effectiveAt ? new Date(result.effectiveAt).toLocaleDateString() : 'the end of the billing period'
        setNotice(`Your plan change is scheduled for ${when}. Your current plan stays active until then.`)
      } else {
        setNotice('Plan change submitted. Your plan and limits update after Stripe confirms payment by webhook.')
      }
      await refresh()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to update the subscription.')
    } finally {
      setBusyPlan('')
    }
  }

  async function cancelSubscription() {
    if (!window.confirm('Cancel this subscription at the end of the current paid period?')) return
    setBusyPlan('cancellation')
    setError('')
    setNotice('')
    try {
      const result = await apiRequest<{ effectiveAt: string | null }>('/v1/billing/cancel', accessToken, { method: 'POST' })
      const when = result.effectiveAt ? new Date(result.effectiveAt).toLocaleDateString() : 'the end of the billing period'
      setNotice(`Cancellation is scheduled for ${when}. Your current plan stays active until then.`)
      await refresh()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to cancel the subscription.')
    } finally {
      setBusyPlan('')
    }
  }

  async function resumeSubscription() {
    setBusyPlan('cancellation')
    setError('')
    setNotice('')
    try {
      await apiRequest('/v1/billing/cancellation', accessToken, { method: 'DELETE' })
      setNotice('Subscription cancellation reversed.')
      await refresh()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to resume the subscription.')
    } finally {
      setBusyPlan('')
    }
  }

  const checkoutState = new URLSearchParams(window.location.search).get('checkout')
  const subscriptionStatus = subscription?.status ?? usage?.subscriptionStatus ?? ''
  const isCancellationScheduled = subscriptionStatus === 'CANCELLED' && Boolean(subscription?.renewsAt)

  return (
    <div className="page-stack billing-page">
      <header className="page-heading">
        <div><p className="eyebrow">Plan & usage</p><h1>Billing</h1><p>Manage your organization plan, monitor usage, and review invoices.</p></div>
        <button className="secondary-button billing-refresh" disabled={loading} onClick={() => { setLoading(true); setError(''); void refresh() }} type="button">Refresh billing</button>
      </header>
      {error && <p className="form-message error-message" role="alert">{error}</p>}
      {notice && <p className="form-message success-message" role="status">{notice}</p>}
      {checkoutState === 'success' && <p className="form-message success-message" role="status">
        Checkout returned successfully. Subscription changes take effect only after a verified Stripe webhook; refresh to see the current status.
      </p>}
      {checkoutState === 'cancelled' && <p className="form-message" role="status">Checkout was cancelled. No plan change was applied.</p>}

      {loading && <p className="billing-loading" role="status">Loading billing information…</p>}
      {!loading && subscription && (
        <section className="panel billing-current-plan" aria-labelledby="billing-current-heading">
          <div className="panel-heading">
            <div><p className="eyebrow">Current subscription</p><h2 id="billing-current-heading">{subscription.effectivePlan.name} plan</h2>
              <p>{price(subscription.effectivePlan.monthlyPrice, subscription.effectivePlan.currency)} per month · {subscription.billingCycle.toLowerCase()}</p></div>
            <span className={`status-pill billing-status billing-status-${subscription.status.toLowerCase()}`}>{subscription.status.replaceAll('_', ' ')}</span>
          </div>
          {subscription.status === 'PAST_DUE' && <p className="billing-status-message" role="status">
            Payment needs attention. Paid features remain available through {subscription.graceEndsAt ? new Date(subscription.graceEndsAt).toLocaleDateString() : 'the grace period'}.
          </p>}
          {isCancellationScheduled && <p className="billing-status-message" role="status">
            Cancellation is scheduled. Paid plan access continues through {subscription.renewsAt ? new Date(subscription.renewsAt).toLocaleDateString() : 'the current billing period'}.
          </p>}
          {isOwner && subscription.plan.monthlyPrice > 0 && (
            <div className="billing-current-actions">
              {isCancellationScheduled
                ? <button className="secondary-button" disabled={busyPlan !== ''} onClick={() => void resumeSubscription()} type="button">Keep subscription</button>
                : <button className="quiet-button billing-cancel-button" disabled={busyPlan !== ''} onClick={() => void cancelSubscription()} type="button">Cancel at period end</button>}
            </div>
          )}
        </section>
      )}

      {canViewUsage && usage && (
        <section className="panel billing-usage-panel" aria-labelledby="billing-usage-heading">
          <div className="panel-heading"><div><h2 id="billing-usage-heading">Monthly usage</h2>
            <p>API requests reset on the first day of each UTC month.</p></div>
            <span className="status-pill">{usage.plan.name} limits</span>
          </div>
          <div className="billing-usage-grid">
            <BillingUsageCard label="Seats" metric={usage.seats} />
            <BillingUsageCard label="Projects" metric={usage.projects} />
            <BillingUsageCard label="API requests" metric={usage.apiRequests} />
          </div>
        </section>
      )}

      <section className="billing-plans-section" aria-labelledby="billing-plans-heading">
        <div className="billing-section-heading"><div><p className="eyebrow">Plans</p><h2 id="billing-plans-heading">Choose the right plan</h2>
          <p>Plan changes are verified by Stripe before limits or entitlements change.</p></div></div>
        <div className="billing-plan-grid">
          {plans.map((plan) => (
            <article className={`panel billing-plan-card${plan.isCurrent ? ' billing-plan-current' : ''}`} key={plan.id}>
              <div className="billing-plan-heading"><div><h3>{plan.name}</h3><p>{price(plan.monthlyPrice, plan.currency)}<span> / month</span></p></div>
                {subscription?.effectivePlan.id === plan.id && <span className="status-pill">Current</span>}
              </div>
              <ul className="billing-feature-list">
                <li>{plan.seatLimit} seats</li>
                <li>{plan.projectLimit === null ? 'Unlimited projects' : `${plan.projectLimit} projects`}</li>
                <li>{plan.apiRequestsPerMonth.toLocaleString()} API requests / month</li>
                <li>{plan.features.ADVANCED_ANALYTICS ? 'Advanced analytics included' : 'Advanced analytics unavailable'}</li>
              </ul>
              {isOwner && <button
                className={plan.isCurrent ? 'secondary-button' : 'primary-button'}
                disabled={busyPlan !== '' || plan.isCurrent}
                onClick={() => void changePlan(plan)}
                type="button"
              >
                {busyPlan === plan.id ? 'Submitting…' : plan.isCurrent ? 'Current plan' : plan.monthlyPrice > (subscription?.effectivePlan.monthlyPrice ?? 0) ? `Upgrade to ${plan.name}` : `Change to ${plan.name}`}
              </button>}
            </article>
          ))}
        </div>
        {!isOwner && <p className="subtle-note">Only an organization Owner can change subscription plans or view invoices.</p>}
      </section>

      {isOwner && (
        <section className="panel billing-invoices" aria-labelledby="billing-invoices-heading">
          <div className="panel-heading"><div><h2 id="billing-invoices-heading">Billing history</h2><p>Invoices from Stripe test mode.</p></div></div>
          {invoices.length
            ? <div className="billing-invoice-list">{invoices.map((invoice) => (
              <article className="billing-invoice-row" key={invoice.id}>
                <div><strong>{invoice.number ?? invoice.id}</strong><span>{new Date(invoice.createdAt).toLocaleDateString()} · {invoice.status ?? 'unknown'}</span></div>
                <strong>{price(invoice.amountPaid || invoice.amountDue, invoice.currency)}</strong>
                <div className="billing-invoice-links">
                  {invoice.hostedInvoiceUrl && <a href={invoice.hostedInvoiceUrl} rel="noreferrer" target="_blank">View invoice</a>}
                  {invoice.invoicePdfUrl && <a href={invoice.invoicePdfUrl} rel="noreferrer" target="_blank">PDF</a>}
                </div>
              </article>
            ))}</div>
            : <p className="billing-empty">No invoices are available for this organization yet.</p>}
          {invoicePages.length > 0 && invoices.length > 0 && <nav aria-label="Billing history pages" className="list-pagination">
            <label>Per page<select aria-label="Billing history page size" disabled={invoiceLoading} onChange={(event) => { setInvoiceLoading(true); setInvoicePageSize(Number(event.target.value)) }} value={invoicePageSize}>{[10, 20, 50, 100].map((size) => <option key={size} value={size}>{size}</option>)}</select></label>
            <div><button className="secondary-button" disabled={invoiceLoading || invoicePage <= 1} onClick={() => { setInvoices(invoicePages[invoicePage - 2] ?? []); setInvoicePage((current) => Math.max(1, current - 1)) }} type="button">Previous</button><span>Page {invoicePage}</span><button className="secondary-button" disabled={invoiceLoading || !invoiceMoreByPage[invoicePage - 1] || !invoiceCursorByPage[invoicePage - 1]} onClick={() => void nextInvoicePage()} type="button">Next</button></div>
          </nav>}
        </section>
      )}
    </div>
  )
}
