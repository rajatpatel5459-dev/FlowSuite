import { Prisma, type PrismaClient } from '@prisma/client'

const defaultPlans = [
  {
    name: 'Free',
    monthlyPrice: 0,
    currency: 'INR',
    seatLimit: 3,
    projectLimit: 2,
    apiRequestsPerMonth: 1_000,
    features: { advancedAnalytics: false },
  },
  {
    name: 'Starter',
    monthlyPrice: 499,
    currency: 'INR',
    seatLimit: 10,
    projectLimit: 20,
    apiRequestsPerMonth: 10_000,
    features: { advancedAnalytics: false },
  },
  {
    name: 'Professional',
    monthlyPrice: 999,
    currency: 'INR',
    seatLimit: 50,
    projectLimit: null,
    apiRequestsPerMonth: 100_000,
    features: { advancedAnalytics: true },
  },
] satisfies Prisma.PlanCreateInput[]

export async function seedDefaultPlans(client: PrismaClient): Promise<void> {
  for (const plan of defaultPlans) {
    await client.plan.upsert({
      where: { name: plan.name },
      update: {},
      create: plan,
    })
  }
}
