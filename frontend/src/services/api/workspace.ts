import type { ApiList } from './client'

export interface Project {
  id: string
  name: string
  description: string | null
  status: 'ACTIVE' | 'ARCHIVED'
  archivedAt: string | null
  updatedAt: string
  assignments?: Array<{ membershipId: string; membership?: Membership }>
  _count?: { tasks: number }
}

export interface Task {
  id: string
  projectId: string
  title: string
  description: string | null
  status: 'TODO' | 'IN_PROGRESS' | 'DONE'
  dueAt: string | null
  updatedAt: string
  project?: { id: string; name: string; status: 'ACTIVE' | 'ARCHIVED' }
  assigneeMembershipId: string | null
  assignee?: Membership | null
}

export interface Customer {
  id: string
  name: string
  email: string | null
  phone: string | null
  archivedAt: string | null
  updatedAt: string
}

export interface Membership {
  id: string
  role: 'OWNER' | 'ADMIN' | 'MANAGER' | 'MEMBER'
  status?: 'ACTIVE' | 'INACTIVE'
  user?: { id: string; name: string; email?: string }
}

export interface AssignableMember {
  id: string
  role: Membership['role']
  user: { id: string; name: string }
}

export interface Invitation {
  id: string
  email: string
  role: Membership['role']
  status: 'PENDING' | 'ACCEPTED'
  expiresAt: string
  acceptedAt: string | null
  createdAt: string
}

export interface Organization {
  id: string
  name: string
  createdAt: string
  updatedAt: string
}

export interface DashboardData {
  metrics: {
    activeProjects: number
    tasks: Record<'TODO' | 'IN_PROGRESS' | 'DONE', number>
    activeCustomers: number | null
  }
  projectSummary: Array<{ id: string; name: string; status: string; taskCount: number }>
  recentActivity: Array<{
    id: string
    action: string
    targetType: string | null
    targetId: string | null
    actorName: string
    createdAt: string
  }>
}

export type ListResponse<T> = ApiList<T>
